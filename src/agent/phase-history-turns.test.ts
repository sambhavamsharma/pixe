import type { Message } from "@inngest/agent-kit";
import { describe, expect, it } from "vitest";

import { CONTINUE_TURN, endOnUserTurn } from "./phase-history";

/*
 * The request the repo editor sent on every turn of every local-model bench
 * run (from the trace): system, the task, the task again, and the planner's
 * report as an assistant message. Both qwen3:4b and qwen2.5-coder:7b answered
 * it with an empty message - 16 of 19 calls - and the run ended with nothing
 * changed.
 */
const task = "Add a capitalize function to text.js so that npm test passes.";
const prompt: Message[] = [
  { type: "text", role: "system", content: "You are a senior engineer..." },
  { type: "text", role: "user", content: task },
];
const plan: Message = { type: "text", role: "assistant", content: "<plan>1. text.js - add capitalize</plan>" };

describe("endOnUserTurn", () => {
  it("sends the request once and hands the agent its turn after another phase's report", () => {
    const out = endOnUserTurn(prompt, [{ type: "text", role: "user", content: task }, plan]);
    expect(out).toEqual([plan, { type: "text", role: "user", content: CONTINUE_TURN }]);
  });

  it("hands the turn back after the agent's own text-only reply, too", () => {
    const own: Message = { type: "text", role: "assistant", content: "I will now edit text.js." };
    expect(endOnUserTurn(prompt, [own]).at(-1)).toEqual({ type: "text", role: "user", content: CONTINUE_TURN });
  });

  it("leaves a history that ends on a tool result alone - the model continues from it", () => {
    const call = { type: "tool_call", role: "assistant", tools: [{ type: "tool", id: "1", name: "readFiles", input: {} }], stop_reason: "tool" } as unknown as Message;
    const result = { type: "tool_result", role: "tool_result", tool: { type: "tool", id: "1", name: "readFiles", input: {} }, content: "x", stop_reason: "tool" } as unknown as Message;
    expect(endOnUserTurn(prompt, [call, result])).toEqual([call, result]);
  });

  it("adds nothing to a first turn, which already ends on the request", () => {
    expect(endOnUserTurn(prompt, [])).toEqual([]);
  });

  it("keeps an earlier conversation turn that only happens to be in the history", () => {
    const earlier: Message = { type: "text", role: "user", content: "An earlier, different question" };
    expect(endOnUserTurn(prompt, [earlier])).toEqual([earlier]);
  });
});

describe("a runner's own hand-back", () => {
  it("replaces the generic one when the runner has something specific to say", () => {
    const said = "Nothing in the repository has changed yet.";
    expect(endOnUserTurn(prompt, [plan], said).at(-1)).toEqual({ type: "text", role: "user", content: said });
    expect(endOnUserTurn(prompt, [plan], undefined).at(-1)).toEqual({ type: "text", role: "user", content: CONTINUE_TURN });
  });
});
