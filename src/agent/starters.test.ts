import { beforeAll, describe, expect, it } from "vitest";

import { useTempDatabase } from "@/test/helpers";

/*
 * Starter components: a new site built around components the user pinned.
 * Their source goes straight into the first build's prompt, so the checks are
 * that it is the right source, in the user's order, within budget, and never
 * another account's.
 */

let prisma: typeof import("@/lib/db").default;
let starterSection: typeof import("./component-memory-tools").starterSection;
let getComponentMemory: typeof import("./component-memory-tools").getComponentMemory;

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("@/lib/db")).default;
  ({ starterSection, getComponentMemory } = await import("./component-memory-tools"));
}, 180_000);

let n = 0;
async function component(userId: string, name: string, source: string, kind = "hero") {
  n += 1;
  return prisma.savedComponent.create({
    data: {
      userId,
      name,
      kind,
      summary: `${name} - a ${kind} component.`,
      source,
      sourceHash: `hash-${n}`,
      deps: JSON.stringify(["framer-motion"]),
      pinned: true,
    },
  });
}

describe("starterSection", () => {
  it("pastes the chosen components' source, in the order chosen", async () => {
    const a = await component("u1", "SpotlightCard", "export function SpotlightCard() { return <div>spot</div>; }", "spotlight");
    const b = await component("u1", "LogoMarquee", "export function LogoMarquee() { return <div>marquee</div>; }", "marquee");

    const text = await starterSection("u1", [b.id, a.id]);

    expect(text).toContain("Start from these components");
    expect(text).toContain("<div>marquee</div>");
    expect(text).toContain("<div>spot</div>");
    expect(text.indexOf("LogoMarquee")).toBeLessThan(text.indexOf("SpotlightCard"));
    expect(text).toContain("Imports: framer-motion.");
    // Not a mangled escape: real line breaks between the parts.
    expect(text.split("\n").length).toBeGreaterThan(10);
  });

  /*
   * The ids are stored on the project and read back at build time. Ownership
   * is checked here as well as at creation, so a stored id of someone else's
   * component reads as nothing.
   */
  it("never reads another account's component", async () => {
    const theirs = await component("someone-else", "SecretHero", "export function SecretHero() { return 'their code'; }");
    expect(await starterSection("u1", [theirs.id])).toBe("");
  });

  it("names what does not fit the budget instead of pasting it", async () => {
    const big = "x".repeat(5_000); // two fit the 12,000 budget, a third does not
    const ids = [];
    for (const name of ["BigA", "BigB", "BigC"]) ids.push((await component("u2", name, `export function ${name}() {} // ${big}`)).id);

    const text = await starterSection("u2", ids);

    expect(text).toContain("### BigA");
    expect(text).toContain("### BigB");
    expect(text).not.toContain("### BigC");
    expect(text).toMatch(/Also use: BigC - fetch each with findSavedComponent/);
    expect(text.length).toBeLessThan(13_000);
  });

  it("counts a pasted starter as a use", async () => {
    const c = await component("u3", "Footer", "export function Footer() {}", "footer");
    await starterSection("u3", [c.id]);
    expect((await prisma.savedComponent.findUnique({ where: { id: c.id } }))?.usedCount).toBe(1);
  });
});

describe("getComponentMemory with starters", () => {
  it("puts the starters first, ahead of the general memory", async () => {
    const c = await component("u4", "PricingTable", "export function PricingTable() {}", "pricing");
    const memory = await getComponentMemory("u4", [c.id]);
    expect(memory.prompt.indexOf("Start from these components")).toBeLessThan(
      memory.prompt.indexOf("Components you have built before"),
    );
    expect(memory.tools.map((t) => t.name)).toEqual(["findSavedComponent"]);
  });

  it("is unchanged without starters", async () => {
    await component("u5", "Nav", "export function Nav() {}", "nav");
    const memory = await getComponentMemory("u5");
    expect(memory.prompt).not.toContain("Start from these components");
  });
});
