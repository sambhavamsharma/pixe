import { anthropic, openai, createAgent, type Message } from "@inngest/agent-kit";

import prisma from "@/lib/db";
import { CHAT_PROMPT } from "@/prompt-chat";
import {
  resolveProviderConfig,
  type ResolvedProviderConfig,
} from "@/lib/providers";

type OpenAiParams = NonNullable<Parameters<typeof openai>[0]["defaultParameters"]>;

const makeModel = (config: ResolvedProviderConfig, maxTokens = 2048) =>
  config.provider === "anthropic"
    ? anthropic({
        model: config.reasoningModel,
        apiKey: config.apiKey || undefined,
        defaultParameters: { max_tokens: maxTokens, temperature: 0.7 },
      })
    : openai({
        model: config.reasoningModel,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        defaultParameters: {
          temperature: 0.7,
          max_tokens: maxTokens,
        } as unknown as OpenAiParams,
      });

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

  // Recent turns, oldest first. The newest user message is already stored, and
  // agent-kit takes it as the prompt, so it is not repeated in the history.
  const recent = await prisma.message.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    take: 21,
  });
  const history: Message[] = recent
    .reverse()
    .slice(0, -1)
    .map((m) => ({
      type: "text",
      role: m.role === "ASSISTANT" ? "assistant" : "user",
      content: m.content,
    }));

  const agent = createAgent({
    name: "chat-agent",
    description: "Conversational assistant",
    system: CHAT_PROMPT,
    model: makeModel(config),
  });

  try {
    const { output } = await agent.run(input.value, {
      // @ts-expect-error agent-kit accepts prior messages at runtime
      messages: history,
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
