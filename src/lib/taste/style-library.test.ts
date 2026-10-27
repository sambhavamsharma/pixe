import { describe, expect, it } from "vitest";
import { DEFAULT_STYLE_KEY, GLOBAL_ANTI_PATTERNS, listStyles, STYLE_LIBRARY } from "./style-library";

const REQUIRED_KEYS = ["editorial", "swiss", "brutalist", "luxury", "organic", "futuristic"];

describe("style-library", () => {
  it("contains every required style family", () => {
    for (const key of REQUIRED_KEYS) {
      expect(STYLE_LIBRARY[key], `missing style "${key}"`).toBeDefined();
    }
  });

  it("has no duplicate keys (object keys match each entry's own .key)", () => {
    for (const [key, style] of Object.entries(STYLE_LIBRARY)) {
      expect(style.key).toBe(key);
    }
  });

  it("every entry has non-empty required fields", () => {
    for (const style of listStyles()) {
      expect(style.label.length, `${style.key}.label`).toBeGreaterThan(0);
      expect(style.summary.length, `${style.key}.summary`).toBeGreaterThan(0);
      expect(style.characteristics.length, `${style.key}.characteristics`).toBeGreaterThan(0);
      expect(style.avoid.length, `${style.key}.avoid`).toBeGreaterThan(0);
      expect(style.layoutTendency.length, `${style.key}.layoutTendency`).toBeGreaterThan(0);
      expect(style.shapeLanguage.length, `${style.key}.shapeLanguage`).toBeGreaterThan(0);
      expect(style.typography.pairingHint.length, `${style.key}.typography.pairingHint`).toBeGreaterThan(0);
      expect(style.colorTendency.exampleAccents.length, `${style.key}.colorTendency.exampleAccents`).toBeGreaterThan(0);
      expect(style.motionPhilosophy.length, `${style.key}.motionPhilosophy`).toBeGreaterThan(0);
      expect(style.imageryDirection.length, `${style.key}.imageryDirection`).toBeGreaterThan(0);
    }
  });

  it("the default style key exists in the library", () => {
    expect(STYLE_LIBRARY[DEFAULT_STYLE_KEY]).toBeDefined();
  });

  it("global anti-patterns are non-empty and style-specific avoids differ per style", () => {
    expect(GLOBAL_ANTI_PATTERNS.length).toBeGreaterThan(0);
    const avoidSets = listStyles().map((s) => s.avoid.join("|"));
    expect(new Set(avoidSets).size).toBeGreaterThan(1);
  });
});
