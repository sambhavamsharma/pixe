import { describe, expect, it } from "vitest";
import { parseCritique } from "./vision-client";

describe("parseCritique", () => {
  it("takes a well-formed critique at its word", () => {
    expect(parseCritique({ verdict: "ship", issues: [] })).toEqual({
      verdict: "ship",
      issues: [],
    });
  });

  /*
   * The case that motivated deriving the verdict: qwen2.5vl:7b answered
   * {"verdict":"cat"} on the first real call. Before this, the whole round
   * was discarded.
   */
  it("derives needs-work from issues when the verdict is nonsense", () => {
    const result = parseCritique({
      verdict: "cat",
      issues: [{ description: "hero is empty", fix: "add a headline", severity: "high" }],
    });
    expect(result?.verdict).toBe("needs-work");
    expect(result?.issues).toHaveLength(1);
  });

  it("does not read an empty object as approval", () => {
    expect(parseCritique({})).toBeNull();
    expect(parseCritique({ verdict: "cat", issues: [] })).toBeNull();
  });

  it("keeps a stated verdict even when issues disagree", () => {
    const result = parseCritique({ verdict: "ship", issues: [{ description: "d", fix: "f" }] });
    expect(result?.verdict).toBe("ship");
  });

  it("drops issues missing a description or a fix", () => {
    const result = parseCritique({
      verdict: "needs-work",
      issues: [{ description: "only this" }, { description: "d", fix: "f" }],
    });
    expect(result?.issues).toHaveLength(1);
  });

  it("defaults an unknown severity to medium", () => {
    const result = parseCritique({
      verdict: "needs-work",
      issues: [{ description: "d", fix: "f", severity: "catastrophic" }],
    });
    expect(result?.issues[0].severity).toBe("medium");
  });

  it("rejects non-objects", () => {
    expect(parseCritique(null)).toBeNull();
    expect(parseCritique("ship")).toBeNull();
  });
});
