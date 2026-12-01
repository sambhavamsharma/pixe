import { AgentResult, TextMessage } from "@inngest/agent-kit";
import { connectSandbox } from "./sandbox";

export async function getSandbox(sandboxId: string) {
  return connectSandbox(sandboxId);
}

export function lastAssistantTextMessageContent(result: AgentResult) {
  const lastAssistantTextMessageIndex = result.output.findLastIndex(
    (message) => message.role === "assistant"
  );

  const message = result.output[lastAssistantTextMessageIndex] as
    | TextMessage
    | undefined;

  return message?.content
    ? typeof message.content === "string"
      ? message.content
      : message.content.map((c) => c.text).join("")
    : undefined;
}

export const parseAgentOutput = (value: unknown): string => {
  const output = (Array.isArray(value) ? value[0] : undefined) as { type?: string; content?: unknown } | undefined;

  if (output?.type !== "text") {
    return "Fragment";
  }

  return Array.isArray(output.content) ? output.content.join("") : String(output.content ?? "");
};
