import { describe, expect, it } from "vitest";
import { buildDesignSystem } from "./design-system";
import { resolveDesignDirection } from "./resolve";

const SIZE_ORDER = ["sm", "base", "lg", "5xl", "6xl", "7xl", "8xl"];
const sizeRank = (cls: string) => SIZE_ORDER.indexOf(cls.match(/text-(\w+)/)?.[1] ?? "");

describe("buildDesignSystem", () => {
  const direction = resolveDesignDirection({ styleKeys: ["editorial"] });

  it("is deterministic - same input twice produces identical output", () => {
    const a = buildDesignSystem(direction, { boldness: 70 });
    const b = buildDesignSystem(direction, { boldness: 70 });
    expect(a).toEqual(b);
  });

  it("boldness monotonically increases hero type size", () => {
    const low = buildDesignSystem(direction, { boldness: 0 });
    const high = buildDesignSystem(direction, { boldness: 100 });
    expect(sizeRank(high.typeScale.hero)).toBeGreaterThan(sizeRank(low.typeScale.hero));
  });

  it("minimalism monotonically increases section spacing", () => {
    const dense = buildDesignSystem(direction, { minimalism: 0 });
    const airy = buildDesignSystem(direction, { minimalism: 100 });
    const pxValue = (cls: string) => Number(cls.replace("py-", ""));
    expect(pxValue(airy.spacingScale.section)).toBeGreaterThan(pxValue(dense.spacingScale.section));
  });

  it("motion=0 disables animation and motion=100 enables it", () => {
    const still = buildDesignSystem(direction, { motion: 0 });
    const expressive = buildDesignSystem(direction, { motion: 100 });
    expect(still.animation.use).toBe(false);
    expect(expressive.animation.use).toBe(true);
    expect(Number(expressive.animation.duration.replace("ms", ""))).toBeGreaterThan(
      Number(still.animation.duration.replace("ms", "")),
    );
  });

  it("a Swiss-leaning direction gets zero radius and no shadow regardless of sliders", () => {
    const swissDirection = resolveDesignDirection({ styleKeys: ["swiss"] });
    const system = buildDesignSystem(swissDirection, { experimentation: 100, boldness: 100 });
    expect(system.radius.none).toBe(true);
    expect(system.shadow).toBe("none");
  });

  it("a Luxury-leaning direction gets soft radius, differing from Swiss", () => {
    const luxuryDirection = resolveDesignDirection({ styleKeys: ["luxury"] });
    const swissDirection = resolveDesignDirection({ styleKeys: ["swiss"] });
    const luxurySystem = buildDesignSystem(luxuryDirection);
    const swissSystem = buildDesignSystem(swissDirection);
    expect(luxurySystem.radius.none).toBe(false);
    expect(luxurySystem.radius.lg).not.toBe(swissSystem.radius.lg);
  });
});
