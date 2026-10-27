import { createAgent, createTool, openai } from "@inngest/agent-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { toolParams } from "@/lib/tool-schema";

import { runAgentToCompletion } from "./agent-loop";

/*
 * Against a fake OpenAI-compatible endpoint: the model calls readFile, then
 * finishes. The second request must carry the first call's result - the
 * thing a bare agent.run(..., { maxIter }) drops.
 */

const completion = (message: Record<string, unknown>, finish: string) =>
  new Response(
    JSON.stringify({
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "fake",
      choices: [{ index: 0, message, finish_reason: finish }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

afterEach(() => vi.unstubAllGlobals());

function setup(responses: Response[]) {
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return responses.shift() ?? completion({ role: "assistant", content: "done" }, "stop");
    }),
  );
  const readFile = createTool({
    name: "readFile",
    description: "Read files",
    parameters: toolParams({ files: z.array(z.string()) }),
    handler: async () => "FILE CONTENT 42",
  });
  const agent = createAgent<{ files: Record<string, string> }>({
    name: "test-agent",
    system: "You fix things.",
    model: openai({ model: "fake", baseUrl: "http://fake.local/v1/", apiKey: "x" }),
    tools: [readFile],
  });
  return { bodies, agent };
}

describe("runAgentToCompletion", () => {
  it("gives the model its tool results on the next turn, and stops at the done tag", async () => {
    const { bodies, agent } = setup([
      completion(
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: { name: "readFile", arguments: '{"files":["a.ts"]}' } }],
        },
        "tool_calls",
      ),
      completion({ role: "assistant", content: "Fixed it. <repair_done>" }, "stop"),
    ]);

    const r = await runAgentToCompletion(agent, "Fix the import", { maxIter: 6, state: { files: {} }, doneTag: "<repair_done>" });

    expect(bodies).toHaveLength(2);
    const second = JSON.stringify(bodies[1].messages);
    expect(second).toContain("FILE CONTENT 42");
    expect(bodies[1].messages.some((m) => m.role === "tool")).toBe(true);
    expect(r.finished).toBe(true);
  });

  it("stops when a turn answers without calling a tool, instead of looping to the budget", async () => {
    const { bodies, agent } = setup([completion({ role: "assistant", content: "I think it is fine." }, "stop")]);
    const r = await runAgentToCompletion(agent, "Fix the import", { maxIter: 6, state: { files: {} }, doneTag: "<repair_done>" });
    expect(bodies).toHaveLength(1);
    expect(r.finished).toBe(false);
  });
});
