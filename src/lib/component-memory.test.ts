import { describe, expect, it } from "vitest";

import {
  classifyComponent,
  componentDeps,
  exportedComponentName,
  queryTerms,
  scoreComponent,
} from "./component-memory";

describe("exportedComponentName", () => {
  it("finds the component across the export shapes an agent writes", () => {
    expect(exportedComponentName("export default function Hero() {}")).toBe("Hero");
    expect(exportedComponentName("export function BentoGrid() {}")).toBe("BentoGrid");
    expect(exportedComponentName("export const Marquee = () => {}")).toBe("Marquee");
    // Assigned first, then default-exported, is a shape agents write too.
    expect(exportedComponentName("const Nav = () => {};\nexport default Nav;")).toBe("Nav");
  });

  it("ignores lowercase exports, which are helpers rather than components", () => {
    expect(exportedComponentName("export const cn = () => {}")).toBeNull();
    expect(exportedComponentName("export function formatDate() {}")).toBeNull();
  });
});

describe("classifyComponent", () => {
  it("places components by their distinguishing feature", () => {
    expect(classifyComponent("SpotlightCard", "onMouseMove sets --mouse-x")).toBe("spotlight");
    expect(classifyComponent("LogoStrip", "an infinite marquee of logos")).toBe("marquee");
    expect(classifyComponent("Features", "a bento layout")).toBe("bento");
    expect(classifyComponent("Questions", "an Accordion of answers")).toBe("faq");
  });

  /*
   * Ordering matters here: nearly every component contains a heading, so a
   * hero signal checked early would swallow most of the other kinds.
   */
  it("prefers the specific kind over the generic one", () => {
    const source = "<h1>Pricing</h1> three tiers, per month";
    expect(classifyComponent("PricingTable", source)).toBe("pricing");
  });

  it("falls back to other rather than guessing", () => {
    expect(classifyComponent("Widget", "just a div")).toBe("other");
  });
});

describe("componentDeps", () => {
  it("reduces a specifier to its package", () => {
    const source = [
      'import { motion } from "framer-motion";',
      'import x from "framer-motion/dist/y";',
      'import { Button } from "@/components/ui/button";',
      'import { z } from "./local";',
      'import a from "@radix-ui/react-accordion";',
    ].join("\n");
    expect(componentDeps(source)).toEqual(["@radix-ui/react-accordion", "framer-motion"]);
  });

  it("does not treat project-relative imports as packages", () => {
    expect(componentDeps('import a from "../x";\nimport b from "@/lib/utils";')).toEqual([]);
  });
});

describe("queryTerms", () => {
  it("drops filler that would match everything", () => {
    expect(queryTerms("build me a marquee component")).toEqual(["marquee"]);
  });

  it("is empty for a query with nothing to match on", () => {
    expect(queryTerms("a the and")).toEqual([]);
  });
});

describe("scoreComponent", () => {
  const base = { name: "Marquee", kind: "marquee", summary: "a marquee", source: "x", usedCount: 0 };

  it("ranks a kind match above an incidental mention in the source", () => {
    const exact = scoreComponent(base, ["marquee"]);
    const mention = scoreComponent(
      { name: "Hero", kind: "hero", summary: "a hero", source: "// like a marquee", usedCount: 0 },
      ["marquee"],
    );
    expect(exact).toBeGreaterThan(mention);
  });

  it("scores zero when nothing matches, so unrelated components are not returned", () => {
    expect(scoreComponent(base, ["accordion"])).toBe(0);
  });

  it("gives a reused component a nudge, but not enough to beat a real match", () => {
    const reused = scoreComponent({ ...base, usedCount: 3 }, ["marquee"]);
    expect(reused).toBeGreaterThan(scoreComponent(base, ["marquee"]));

    const wrongKindButReused = scoreComponent(
      { name: "Hero", kind: "hero", summary: "a hero", source: "marquee", usedCount: 3 },
      ["marquee"],
    );
    expect(scoreComponent(base, ["marquee"])).toBeGreaterThan(wrongKindButReused);
  });

  it("scores zero for an empty query rather than returning everything", () => {
    expect(scoreComponent(base, [])).toBe(0);
  });

  /*
   * Pinning is the user saying "prefer this one". It has to change what a
   * build actually receives, not only how the gallery is sorted - otherwise
   * curating the memory would be cosmetic.
   */
  it("ranks a pinned component above an unpinned one of the same kind", () => {
    const pinned = scoreComponent({ ...base, name: "OtherMarquee", pinned: true }, ["marquee"]);
    expect(pinned).toBeGreaterThan(scoreComponent(base, ["marquee"]));
  });

  it("does not let pinning surface a component that does not match at all", () => {
    expect(scoreComponent({ ...base, pinned: true }, ["accordion"])).toBe(0);
  });
});
