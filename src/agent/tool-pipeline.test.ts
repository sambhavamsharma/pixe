import { createTool } from "@inngest/agent-kit";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { canonicalArgs, pruneMiddle, repeatReminder, RepeatTracker, ToolPipeline } from "./tool-pipeline";

const opts = { projectId: "", runId: null, maxInlineChars: 100, headChars: 40, tailChars: 20, thresholds: [3, 5, 8] };
const ctx = (agent: string) => ({ agent: { name: agent } }) as never;

describe("canonical arguments", () => {
  it("treats key order as the same call", () => {
    expect(canonicalArgs({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(canonicalArgs({ a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 }));
  });
});

describe("repeat guard", () => {
  it("counts identical consecutive calls per agent, and resets on any other call", () => {
    const t = new RepeatTracker();
    expect(t.observe("coder", "verifyApp", {})).toBe(1);
    expect(t.observe("coder", "verifyApp", {})).toBe(2);
    // Another agent has its own chain.
    expect(t.observe("qa", "verifyApp", {})).toBe(1);
    expect(t.observe("coder", "verifyApp", {})).toBe(3);
    // A write in between is progress: the chain starts again.
    expect(t.observe("coder", "createOrUpdateFiles", { files: [] })).toBe(1);
    expect(t.observe("coder", "verifyApp", {})).toBe(1);
  });

  it("reminds at the thresholds only - gently first, then with the call named", () => {
    const at = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => repeatReminder("terminal", n, '{"command":"ls"}', [3, 5, 8]));
    expect(at.map((r) => r !== null)).toEqual([false, false, true, false, true, false, false, true, false]);
    expect(at[2]).toMatch(/3 times in a row/);
    expect(at[4]).toMatch(/terminal × 5/);
    expect(at[4]).toContain('{"command":"ls"}');
  });
});

describe("oversized results", () => {
  it("keeps the head and the tail, and says how to read the middle", () => {
    const text = "H".repeat(60) + "M".repeat(100) + "T".repeat(40);
    const cut = pruneMiddle(text, opts, "out-1")!;
    expect(cut.startsWith("H".repeat(40))).toBe(true);
    // The end of a log is where the error is: it survives.
    expect(cut.endsWith("T".repeat(20))).toBe(true);
    expect(cut).toContain('"id": "out-1"');
    expect(cut).toContain("never rewrite a whole file");
    expect(pruneMiddle("short", opts, "x")).toBeNull();
  });
});

describe("the pipeline", () => {
  const echo = createTool({
    name: "echo",
    description: "",
    parameters: z.object({ text: z.string() }),
    handler: async ({ text }: { text: string }) => text,
  });

  it("cuts a long result, keeps the whole of it for paging, and pages through it exactly", async () => {
    const p = new ToolPipeline(opts);
    const wrapped = p.wrap(echo);
    const long = Array.from({ length: 1_000 }, (_, i) => String(i % 10)).join("");
    const out = (await wrapped.handler({ text: long }, ctx("coder"))) as string;
    expect(out.length).toBeLessThan(long.length);
    const id = /"id": "(out-[0-9a-f]+)"/.exec(out)![1];
    // Reading the omitted middle back, page by page, reconstructs the original.
    let rebuilt = "";
    let offset = 0;
    for (;;) {
      const page = p.readSpill(id, offset, 70);
      const body = page.slice(page.indexOf("\n") + 1);
      rebuilt += body;
      offset += body.length;
      if (page.includes("that is the end")) break;
    }
    expect(rebuilt).toBe(long);
  });

  it("adds the reminder to the third identical call's result", async () => {
    const p = new ToolPipeline(opts);
    const wrapped = p.wrap(echo);
    const results = [];
    for (let i = 0; i < 3; i++) results.push((await wrapped.handler({ text: "same" }, ctx("coder"))) as string);
    expect(results[0]).toBe("same");
    expect(results[2]).toMatch(/^same\n\n\[Pixe: you have now called echo 3 times/);
  });

  it("passes a tool's error on unchanged, and never wraps twice", async () => {
    const boom = createTool({ name: "boom", description: "", parameters: z.object({}), handler: async () => { throw new Error("kaput"); } });
    const p = new ToolPipeline(opts);
    await expect(p.wrap(boom).handler({}, ctx("coder"))).rejects.toThrow("kaput");
    const once = p.wrap(echo);
    expect(p.wrap(once)).toBe(once);
  });
});
