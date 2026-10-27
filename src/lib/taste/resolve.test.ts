import { describe, expect, it } from "vitest";
import { resolveDesignDirection } from "./resolve";
import { DEFAULT_STYLE_KEY, getStyle } from "./style-library";

describe("resolveDesignDirection", () => {
  it("never throws and always returns a direction, even for empty input", () => {
    const direction = resolveDesignDirection({});
    expect(direction).toBeDefined();
    expect(direction.styleBlend[0].key).toBe(DEFAULT_STYLE_KEY);
  });

  it("a single style at weight 1 resolves to that style's own traits", () => {
    const direction = resolveDesignDirection({ styleKeys: ["swiss"] });
    const swiss = getStyle("swiss")!;
    expect(direction.styleBlend).toEqual([{ key: "swiss", weight: 1 }]);
    expect(direction.motionPhilosophy).toBe(swiss.motionPhilosophy);
    expect(direction.palette.accent).toBe(swiss.colorTendency.exampleAccents[0]);
  });

  it("a two-style blend contains traits from both and none unique to a third style", () => {
    const direction = resolveDesignDirection({ blend: { editorial: 0.65, luxury: 0.35 } });
    const editorial = getStyle("editorial")!;
    const luxury = getStyle("luxury")!;
    const brutalist = getStyle("brutalist")!;

    expect(direction.styleBlend.map((b) => b.key)).toEqual(["editorial", "luxury"]);
    expect(direction.styleBlend[0].weight).toBeCloseTo(0.65, 2);
    expect(direction.styleBlend[1].weight).toBeCloseTo(0.35, 2);

    // shapeLanguage is proportionally merged from both styles.
    const shapeUnion = new Set([...editorial.shapeLanguage, ...luxury.shapeLanguage]);
    for (const s of direction.shapeLanguage) expect(shapeUnion.has(s)).toBe(true);

    // Nothing from an unselected third style should leak in.
    const brutalistOnly = brutalist.shapeLanguage.filter((s) => !shapeUnion.has(s));
    for (const s of brutalistOnly) expect(direction.shapeLanguage).not.toContain(s);
  });

  it("normalizes weights that don't sum to 1", () => {
    const direction = resolveDesignDirection({ blend: { editorial: 2, luxury: 2 } });
    expect(direction.styleBlend[0].weight).toBeCloseTo(0.5, 2);
    expect(direction.styleBlend[1].weight).toBeCloseTo(0.5, 2);
  });

  it("drops unknown style keys instead of throwing", () => {
    const direction = resolveDesignDirection({ styleKeys: ["not-a-real-style"] });
    expect(direction.styleBlend[0].key).toBe(DEFAULT_STYLE_KEY);
  });

  it("drops unknown keys within a blend but keeps the known ones", () => {
    const direction = resolveDesignDirection({ blend: { swiss: 1, "fake-style": 1 } });
    expect(direction.styleBlend).toEqual([{ key: "swiss", weight: 1 }]);
  });

  it("antiPatterns is a union across blended styles, including global ones", () => {
    const direction = resolveDesignDirection({ blend: { brutalist: 0.5, luxury: 0.5 } });
    const brutalist = getStyle("brutalist")!;
    const luxury = getStyle("luxury")!;
    for (const a of brutalist.avoid) expect(direction.antiPatterns).toContain(a);
    for (const a of luxury.avoid) expect(direction.antiPatterns).toContain(a);
  });

  it("is deterministic - same input twice produces the same output", () => {
    const input = { blend: { editorial: 0.6, swiss: 0.4 }, industry: "architecture" };
    expect(resolveDesignDirection(input)).toEqual(resolveDesignDirection(input));
  });
});
