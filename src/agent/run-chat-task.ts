import { createAgent, createState, type Message } from "@inngest/agent-kit";
import { makeModel } from "@/lib/model";

import prisma from "@/lib/db";
import { CHAT_PROMPT, DOCUMENT_PROMPT } from "@/prompt-chat";
import {
  isOverviewQuestion,
  openingPassages,
  retrieve,
  type DocumentChunk,
} from "@/lib/documents";
import {
  CONVERSATION_INPUT,
  conversationMessages,
} from "@/lib/conversation";
import {
  resolveProviderConfig,
} from "@/lib/providers";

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
 * CHAT mode: an ordinary conversation.
 *
 * No sandbox, no tools, no multi-agent network — just the model with the
 * conversation so far. That keeps replies quick, which is what makes chat feel
 * like chat rather than like waiting on a build.
 */
export async function runChatTask(input: {
  projectId: string;
  value: string;
}) {
  const { projectId } = input;

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { userId: true },
  });
  const settings = project
    ? await prisma.settings.findUnique({ where: { userId: project.userId } })
    : null;
  const config = resolveProviderConfig(settings, process.env);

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
    select: { name: true, chunks: true },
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
   * "What is in this document" has no terms to rank on, so BM25 would return
   * whatever shared a stray word. Those questions get the opening passages,
   * which is where a document says what it is.
   */
  const passages = parsed.length
    ? isOverviewQuestion(input.value)
      ? openingPassages(parsed)
      : retrieve(parsed, input.value)
    : [];

  const context = passages.length
    ? "\n\nDocument passages:\n" +
      passages
        .map((p) => `--- ${p.documentName}, passage ${p.i + 1} ---\n${p.text}`)
        .join("\n\n")
    : parsed.length
      ? `\n\nDocument passages:\n(Nothing in ${parsed
          .map((d) => d.name)
          .join(", ")} matched this question. Say so rather than answering ` +
        `from general knowledge.)`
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
    const raw = (e as Error)?.message ?? String(e);
    const status = /status code:\s*(\d+)/.exec(raw)?.[1];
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
