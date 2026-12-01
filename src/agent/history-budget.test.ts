import type { Message } from "@inngest/agent-kit";
import { describe, expect, it } from "vitest";

import { budgetHistory, estimateTokens, historyBudget } from "./history-budget";

const user = (content: string): Message => ({ type: "text", role: "user", content });
const said = (content: string): Message => ({ type: "text", role: "assistant", content });
const call = (id: string, name = "readFile"): Message => ({
  type: "tool_call",
  role: "assistant",
  stop_reason: "tool",
  tools: [{ type: "tool", id, name, input: {} }],
});
const result = (id: string, content: string, name = "readFile"): Message => ({
  type: "tool_result",
  role: "tool_result",
  stop_reason: "tool",
  tool: { type: "tool", id, name, input: {} },
  content: { data: content },
});

/** A run: the request, then turns of reading big files. */
function run(turns: number, size = 8_000): Message[] {
  const h: Message[] = [user("Build a bakery site."), user("It is for Ember & Oak.")];
  for (let i = 0; i < turns; i++) h.push(said(`turn ${i}`), call(`c${i}`), result(`c${i}`, `${i}`.repeat(size)));
  return h;
}

const pairsBalanced = (h: Message[]) => {
  const calls = new Set(h.flatMap((m) => (m.type === "tool_call" ? m.tools.map((t) => t.id) : [])));
  const results = new Set(h.flatMap((m) => (m.type === "tool_result" ? [m.tool.id] : [])));
  return [...results].every((r) => calls.has(r)) && [...calls].every((c) => results.has(c));
};

describe("history budget", () => {
  it("leaves a history that fits alone", () => {
    const h = run(2, 100);
    const out = budgetHistory(h, { budgetTokens: 10_000 });
    expect(out.history).toEqual(h);
    expect(out.report.squeezed + out.report.dropped).toBe(0);
  });

  it("cuts older tool results first and keeps the newest turns verbatim", () => {
    const h = run(6);
    const out = budgetHistory(h, { budgetTokens: estimateTokens(h) * 0.6, keepRecent: 6 });
    expect(estimateTokens(out.history)).toBeLessThanOrEqual(estimateTokens(h) * 0.6);
    expect(out.report.dropped).toBe(0);
    // The last six messages are what the agent is acting on: untouched.
    expect(out.history.slice(-6)).toEqual(h.slice(-6));
    expect(JSON.stringify(out.history[4])).toContain("left out to save context");
  });

  it("drops whole old turns when cutting is not enough - never a result without its call, never the request", () => {
    const h = run(12);
    const budget = 6_000;
    const out = budgetHistory(h, { budgetTokens: budget, keepRecent: 6 });
    expect(estimateTokens(out.history)).toBeLessThanOrEqual(budget);
    expect(out.report.dropped).toBeGreaterThan(0);
    expect(pairsBalanced(out.history)).toBe(true);
    // Every user message survives, and the agent is told what happened.
    const users = out.history.filter((m) => m.type === "text" && m.role === "user").map((m) => (m as { content: string }).content);
    expect(users).toContain("Build a bakery site.");
    expect(users).toContain("It is for Ember & Oak.");
    expect(users.some((u) => u.includes("left out to fit the model's context"))).toBe(true);
  });

  it("budgets for the answer and the system prompt, with headroom", () => {
    expect(historyBudget(8_192, 8_192, 2_000)).toBe(Math.floor(8_192 * 0.8) - 2_048 - 2_000);
    expect(historyBudget(128_000, 8_192, 3_000)).toBe(102_400 - 8_192 - 3_000);
    // Never zero, however small the window.
    expect(historyBudget(4_096, 8_192, 9_000)).toBe(1_000);
  });
});
