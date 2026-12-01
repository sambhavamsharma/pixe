import { createAgent, createState, type Message } from "@inngest/agent-kit";
import { makeModel, makeModelFactory } from "@/lib/model";
import { appendTrace } from "@/lib/call-trace";
import { resolveIntent, INTENT_LABEL, type ChatIntent, type ResolvedIntent } from "@/lib/chat-intent";
import { listDataFiles } from "@/lib/data-files";
import { currentRunId, noteActivity } from "@/lib/run-context";
import { runDataAnalysis } from "./chat/data-analyst";
import { runDocsWriter } from "./chat/docs-writer";
import { runResearch } from "./chat/research";

import prisma from "@/lib/db";
import { CHAT_PROMPT, DOCUMENT_PROMPT } from "@/prompt-chat";
import {
  passageLabel,
  selectPassages,
  type DocumentChunk,
} from "@/lib/documents";
import {
  CONVERSATION_INPUT,
  conversationMessages,
} from "@/lib/conversation";
import {
  resolveProviderConfig,
} from "@/lib/providers";
import { statusOf } from "@/lib/provider-error";
import { settingsForRun } from "@/lib/run-settings";

const parseOutput = (output: Message[]): string => {
  const parts: string[] = [];
  for (const item of output) {
    const any = item as unknown as { type?: string; content?: unknown };
    if (any.type !== "text" || !any.content) continue;
    parts.push(
      Array.isArray(any.content)
        ? any.content
            .map((c) =>
              typeof c === "string" ? c : ((c as { text?: string }).text ?? "")
            )
            .join("")
        : String(any.content)
    );
  }
  return parts.join("").trim();
};

/**
 * How much conversation travels with each message, in characters.
 *
 * Roughly 12k tokens, which leaves room for the reply inside a small context
 * window and is far more than an ordinary chat ever reaches.
 */
const HISTORY_CHAR_BUDGET = 48_000;

/**
 * CHAT mode: a conversation, and the teams behind it.
 *
 * Most messages are answered by one model call with the conversation so far -
 * quick, which is what makes chat feel like chat. Three kinds of message get a
 * team instead (src/agent/chat/), chosen by the composer's picker or, on
 * "auto", by rules in code (src/lib/chat-intent.ts) - never by a model:
 *
 *   research  query planner -> keyless search -> reader -> writer -> claim check
 *   data      analyst writing and running code in a sandbox -> clean re-run check
 *   docs      outline -> passages -> writer -> claim check against the uploads
 *
 * Every team's answer says what was checked and how.
 */
export async function runChatTask(input: {
  projectId: string;
  value: string;
  intent?: ChatIntent;
}) {
  const { projectId } = input;

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { userId: true },
  });
  const settings = project
    ? await settingsForRun(project.userId)
    : null;
  const config = resolveProviderConfig(settings, process.env);
  const localOnly = Boolean((settings as { localOnly?: boolean } | null)?.localOnly);

  /*
   * The conversation so far, newest first so the budget drops the oldest.
   *
   * Errors are excluded. "Your model provider is out of credits" is a message
   * about Pixe, not part of the conversation, and feeding it back as something
   * the assistant said only invites the model to talk about it.
   */
  const recent = await prisma.message.findMany({
    where: { projectId, type: { notIn: ["ERROR", "CANCELLED"] } },
    orderBy: { createdAt: "desc" },
    take: 41,
  });

  // The newest user message is already stored, and agent-kit takes it as the
  // prompt, so it must not appear in the history as well.
  const priorNewestFirst = recent.slice(1);

  /*
   * Bounded by characters rather than a turn count.
   *
   * Twenty turns of one-liners is nothing; twenty turns containing a pasted
   * file is past any context window. Counting characters keeps a long chat
   * working instead of failing once someone pastes something large, and
   * dropping the oldest is what a person would do.
   */
  const kept: typeof priorNewestFirst = [];
  let budget = HISTORY_CHAR_BUDGET;
  for (const m of priorNewestFirst) {
    budget -= m.content.length;
    if (budget < 0) break;
    kept.push(m);
  }

  const history: Message[] = kept.reverse().map((m) => ({
    type: "text",
    role: m.role === "ASSISTANT" ? "assistant" : "user",
    content: m.content,
  }));

  /*
   * Documents attached to this project, and the passages worth showing.
   *
   * Retrieval is lexical and runs here in-process - no embedding service, no
   * API key, nothing downloaded. Only the passages that match the question are
   * put in front of the model, so a 200-page PDF costs the same per answer as
   * a one-page one.
   */
  const documents = await prisma.document.findMany({
    where: { projectId },
    select: { name: true, chunks: true, kind: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const parsed = documents.map((d) => {
    let chunks: DocumentChunk[] = [];
    try {
      chunks = JSON.parse(d.chunks) as DocumentChunk[];
    } catch {
      console.warn(`[chat] unreadable chunks for ${d.name}`);
    }
    return { name: d.name, chunks };
  });

  /*
   * One entry point, because the interesting behaviour is at the edges: a
   * message holding several questions is retrieved for each of them, and a
   * message that matches nothing still gets a spread of the document rather
   * than an empty context. An attached document is never left unused.
   */
  /*
   * Which team answers. A data file that arrived with this message (uploaded
   * after the last reply) is a strong signal; otherwise words decide, or the
   * person's own choice in the composer.
   */
  const lastReplyAt = recent.find((m) => m.role === "ASSISTANT")?.createdAt ?? new Date(0);
  const textDocs = documents.filter((d) => d.kind !== "data");
  const intent: ResolvedIntent = resolveIntent(input.intent, input.value, {
    dataFiles: listDataFiles(projectId).length,
    documents: textDocs.length,
    freshData: documents.some((d) => d.kind === "data" && d.createdAt > lastReplyAt),
  });
  appendTrace(projectId, currentRunId(), {
    kind: "note",
    agent: "router",
    label: `gate: router chose ${intent}`,
    detail: input.intent && input.intent !== "auto" ? "picked in the composer" : "decided by the auto rules",
  });

  if (intent !== "chat") {
    await noteActivity("setup", `${INTENT_LABEL[intent]} team`, input.intent && input.intent !== "auto" ? "as chosen" : "chosen automatically");
    const conversation = history
      .slice(-6)
      .map((m) => {
        const content = (m as { content?: unknown }).content;
        return `${m.role === "assistant" ? "Assistant" : "User"}: ${typeof content === "string" ? content.slice(0, 600) : ""}`;
      })
      .join("\n");
    const toolModel = makeModelFactory(config)(config.codingModel, 0.1);
    const writerModel = makeModelFactory(config, { thinking: false })(config.reasoningModel, 0.3, 4096);
    try {
      const out =
        intent === "data"
          ? await runDataAnalysis({ projectId, question: input.value, conversation, model: toolModel })
          : intent === "research"
            ? await runResearch({ question: input.value, conversation, model: writerModel, localOnly })
            : await runDocsWriter({
                projectId,
                request: input.value,
                conversation,
                documents: parsed.filter((d) => textDocs.some((t) => t.name === d.name)),
                model: writerModel,
              });
      await prisma.message.create({ data: { projectId, content: out.reply, role: "ASSISTANT", type: "RESULT" } });
      await noteActivity("done", out.ok ? "Answered" : "Could not finish");
      return { ok: true, chars: out.reply.length, intent };
    } catch (e) {
      return await saveProviderError(projectId, e);
    }
  }

  const passages = selectPassages(parsed, input.value);

  const context = passages.length
    ? "\n\nDocument passages:\n" +
      passages
        .map((p) => `--- ${passageLabel(p)} ---\n${p.text}`)
        .join("\n\n")
    : "";

  const agent = createAgent({
    name: "chat-agent",
    description: "Conversational assistant",
    // The document rules are only added when there is a document, so an
    // ordinary conversation is not weighed down by instructions about
    // passages that do not exist.
    system: parsed.length ? CHAT_PROMPT + DOCUMENT_PROMPT + context : CHAT_PROMPT,
    model: makeModel(config),
  });

  try {
    /*
     * The whole conversation goes in the state, new message last, and the run
     * input is empty. See conversation.ts: passing the new message to run()
     * puts it BEFORE the history, and the model then answers the previous
     * turn.
     */
    const { output } = await agent.run(CONVERSATION_INPUT, {
      state: createState(
        {},
        { messages: conversationMessages(history, input.value) },
      ),
    });

    const reply =
      parseOutput(output as Message[]) ||
      "Sorry — I didn't manage to put a reply together. Try asking again?";

    await prisma.message.create({
      data: { projectId, content: reply, role: "ASSISTANT", type: "RESULT" },
    });

    return { ok: true, chars: reply.length };
  } catch (e) {
    return await saveProviderError(projectId, e);
  }
}

/** One readable message for a provider failure, with its status for key failover. */
async function saveProviderError(projectId: string, e: unknown) {
  {
    const raw = (e as Error)?.message ?? String(e);
    // A field on the error, not a pattern in its text - see provider-error.ts.
    const status = statusOf(e);
    const explain =
      status === "402"
        ? "Your model provider is out of credits (402). Top it up, or switch to a local Ollama model in Settings."
        : status === "401" || status === "403"
          ? `Your model provider rejected the API key (${status}). Check it in Settings.`
          : status === "429"
            ? "The model provider rate-limited that request (429). Give it a moment and try again."
            : `The model provider failed: ${raw}`;

    await prisma.message.create({
      data: { projectId, content: explain, role: "ASSISTANT", type: "ERROR" },
    });
    return { ok: false, status };
  }
}
