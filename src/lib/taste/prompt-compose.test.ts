import { describe, expect, it } from "vitest";
import { buildDesignSystem } from "./design-system";
import { composeDesignBrief, DESIGN_BRIEF_CHAR_BUDGET } from "./prompt-compose";
import { resolveDesignDirection } from "./resolve";

describe("composeDesignBrief", () => {
  it("stays under the char budget even with a large blend and many anti-patterns", () => {
    const direction = resolveDesignDirection({ blend: { editorial: 0.5, luxury: 0.3, swiss: 0.2 } });
    const system = buildDesignSystem(direction);
    const brief = composeDesignBrief(direction, system);
    expect(brief.length).toBeLessThanOrEqual(DESIGN_BRIEF_CHAR_BUDGET);
  });

  it("includes the resolved accent and a typography note", () => {
    const direction = resolveDesignDirection({ styleKeys: ["luxury"] });
    const system = buildDesignSystem(direction);
    const brief = composeDesignBrief(direction, system);
    expect(brief).toContain(direction.palette.accent);
    expect(brief).toContain(direction.typography.pairingNote);
  });

  /*
   * The cap test above passes on a truncated brief, which is how the default
   * shipped at exactly 2600 chars ending mid-word. This asserts the property
   * that actually matters for the common case.
   */
  it("does not truncate the default direction", () => {
    const direction = resolveDesignDirection({});
    const brief = composeDesignBrief(direction, buildDesignSystem(direction));
    expect(brief.endsWith("…")).toBe(false);
    expect(brief.length).toBeLessThan(DESIGN_BRIEF_CHAR_BUDGET);
  });

  it("names concrete components to build, not just a mood", () => {
    const direction = resolveDesignDirection({});
    const brief = composeDesignBrief(direction, buildDesignSystem(direction));
    expect(direction.signatureComponents?.length).toBeGreaterThan(0);
    for (const component of direction.signatureComponents ?? []) {
      expect(brief).toContain(component);
    }
    expect(brief).toContain("Easing:");
  });

  it("does not print the grid sentence twice", () => {
    const direction = resolveDesignDirection({});
    const brief = composeDesignBrief(direction, buildDesignSystem(direction));
    const grid = direction.layout.grid;
    expect(brief.indexOf(grid)).toBe(brief.lastIndexOf(grid));
  });

  it("includes anti-pattern bullets", () => {
    const direction = resolveDesignDirection({ styleKeys: ["swiss"] });
    const system = buildDesignSystem(direction);
    const brief = composeDesignBrief(direction, system);
    expect(brief).toContain("Avoid:");
    expect(brief).toContain(direction.antiPatterns[0]);
  });
});
