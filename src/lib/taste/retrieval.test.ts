import { describe, expect, it } from "vitest";
import {
  critique_design,
  get_anti_patterns,
  get_industry_guidance,
  get_style_references,
  get_typography_pairings,
} from "./retrieval";

describe("retrieval functions", () => {
  it("get_style_references returns definitions for known keys and skips unknown ones", () => {
    const refs = get_style_references(["editorial", "not-real", "swiss"]);
    expect(refs.map((r) => r.key)).toEqual(["editorial", "swiss"]);
  });

  it("get_typography_pairings returns curated pairings for a style", () => {
    const pairings = get_typography_pairings(["luxury"]);
    expect(pairings.length).toBeGreaterThan(0);
    expect(pairings[0]).toHaveProperty("heading");
    expect(pairings[0]).toHaveProperty("body");
  });

  it("get_anti_patterns de-duplicates a union of global + style-specific patterns", () => {
    const a = get_anti_patterns(["editorial"]);
    const b = get_anti_patterns(["editorial", "editorial"]);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
  });

  it("get_industry_guidance is null-safe for an unknown industry", () => {
    expect(get_industry_guidance("not-a-real-industry")).toBeNull();
    expect(get_industry_guidance(undefined)).toBeNull();
  });

  it("get_industry_guidance returns guidance for a known industry", () => {
    expect(get_industry_guidance("restaurant")).not.toBeNull();
  });

  it("critique_design wraps detectCliches", () => {
    const result = critique_design({ "app/page.tsx": `<h2>Feature One</h2>` });
    expect(result.flags.some((f) => f.code === "PLACEHOLDER_COPY")).toBe(true);
  });
});
