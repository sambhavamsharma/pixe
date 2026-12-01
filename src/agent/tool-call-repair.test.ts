import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAgent, createTool, openai } from "@inngest/agent-kit";
import { z } from "zod";

/*
 * "Failed to parse JSON with backticks", end to end: a real agent-kit agent,
 * a real tool, the real provider throttle, and a fake provider sending the
 * malformed tool calls small models actually produce.
 */
process.env.PROVIDER_MIN_INTERVAL_MS = "0";

let installProviderThrottle: typeof import("@/lib/provider-throttle").installProviderThrottle;

beforeAll(async () => {
  ({ installProviderThrottle } = await import("@/lib/provider-throttle"));
});

afterEach(() => vi.unstubAllGlobals());

const reply = (args: string) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "c1", type: "function", function: { name: "writeFile", arguments: args } }],
          },
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

function setup(args: string, opts: { throttle: boolean }) {
  vi.stubGlobal("fetch", vi.fn(async () => reply(args)));
  if (opts.throttle) {
    globalThis.__pixeThrottleInstalled = false;
    installProviderThrottle();
  }
  const received: unknown[] = [];
  const agent = createAgent({
    name: "writer",
    system: "x",
    model: openai({ model: "fake", apiKey: "k", baseUrl: "https://fake-llm.test/v1/" }),
    tools: [
      createTool({
        name: "writeFile",
        description: "write a file",
        parameters: z.object({ path: z.string(), content: z.string() }),
        handler: (input) => {
          received.push(input);
          return "written";
        },
      }),
    ],
  });
  return { agent, received };
}

// A file's contents with real line breaks in the JSON string.
const MALFORMED = '{"path":"app/page.tsx","content":"export default function Page() {\n  return <h1>Hi</h1>;\n}"}';

describe("tool-call repair through agent-kit", () => {
  it("without the repair, agent-kit kills the run", async () => {
    const { agent } = setup(MALFORMED, { throttle: false });
    await expect(agent.run("go")).rejects.toThrow(/Failed to parse JSON with backticks/);
  });

  it("with it, the tool runs with the content the model meant", async () => {
    const { agent, received } = setup(MALFORMED, { throttle: true });
    await agent.run("go");
    expect(received).toEqual([
      { path: "app/page.tsx", content: "export default function Page() {\n  return <h1>Hi</h1>;\n}" },
    ]);
  });

  it("an unrepairable call is skipped, and the run survives to tell the model", async () => {
    const { agent, received } = setup('{"path":"app/page.tsx","content":"export default', { throttle: true });
    const result = await agent.run("go");
    expect(received).toEqual([]);
    const text = result.output.map((m) => ("content" in m ? m.content : "")).join("\n");
    expect(text).toMatch(/writeFile was not run/);
  });
});
