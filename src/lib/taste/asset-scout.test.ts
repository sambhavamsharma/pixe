import { describe, expect, it } from "vitest";
import { subjectKeywords } from "./asset-scout";

describe("subjectKeywords", () => {
  it("keeps what a photo would show and drops the business's name and the brief's adjectives", () => {
    const prompt =
      "A one-page site for Marchetti & Voss, a small boutique architecture studio known for " +
      "minimal concrete-and-glass residential homes. Should feel quiet, confident, and premium.";
    expect(subjectKeywords(prompt)).toEqual(["architecture", "concrete", "glass", "residential"]);
  });

  it("finds nothing to search for in a description that names no subject", () => {
    expect(subjectKeywords("the main hero image")).toEqual([]);
  });

  it("keeps a capitalised subject at the start of a sentence", () => {
    expect(subjectKeywords("Pizza restaurant. Wood fired oven in Naples.")).toEqual([
      "pizza",
      "restaurant",
      "wood",
      "fired",
    ]);
  });

  it("respects the limit", () => {
    expect(subjectKeywords("red barn green field blue sky white fence", 2)).toEqual(["red", "barn"]);
  });
});
