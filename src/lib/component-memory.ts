import { createHash } from "node:crypto";

import prisma from "@/lib/db";

/**
 * A per-user memory of components earlier builds produced.
 *
 * The Taste Engine tells an agent what to build ("a spotlight card whose
 * border follows the cursor"); this is what it built last time it was asked.
 * Without it every project re-derives the same handful of patterns from the
 * same brief and gets a different quality of result each time - quality does
 * not accumulate. With it, a component that came out well is a starting point
 * rather than a coin flip.
 *
 * Deliberately not embeddings: the corpus is one user's components, tens of
 * rows, and the queries are literal ("marquee", "faq accordion"). Lexical
 * scoring is enough at this size and costs no API key - the same reasoning as
 * the document retrieval in src/lib/documents.ts.
 */

/** Matches the signature-component vocabulary in src/lib/taste/style-library.ts. */
export const COMPONENT_KINDS = [
  "hero",
  "bento",
  "spotlight",
  "marquee",
  "counter",
  "faq",
  "nav",
  "footer",
  "pricing",
  "testimonial",
  "cta",
  "other",
] as const;

export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/**
 * Signals that place a component in a kind, checked against name + source.
 *
 * Order matters: the specific patterns come first, because almost every
 * component contains a heading and would otherwise classify as a hero.
 */
const KIND_SIGNALS: [ComponentKind, RegExp][] = [
  ["spotlight", /spotlight|mouse-?move|--mouse-x|cursor/i],
  ["marquee", /marquee|ticker|infinite[\s-]*scroll/i],
  ["bento", /bento/i],
  ["counter", /counter|countup|count-up/i],
  ["faq", /faq|accordion|frequently asked/i],
  ["pricing", /pricing|per month|tier/i],
  ["testimonial", /testimonial|quote|review/i],
  ["nav", /navbar|<nav\b/i],
  ["footer", /<footer\b|footer/i],
  ["cta", /call to action|\bcta\b/i],
  ["hero", /hero|<h1\b/i],
];

export function classifyComponent(name: string, source: string): ComponentKind {
  const haystack = `${name}\n${source}`;
  for (const [kind, signal] of KIND_SIGNALS) {
    if (signal.test(haystack)) return kind;
  }
  return "other";
}

/** The bare package specifiers a component imports, so a reuse knows its needs. */
export function componentDeps(source: string): string[] {
  const found = new Set<string>();
  for (const [, spec] of source.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(\s*)["']([^"']+)["']/g,
  )) {
    if (spec.startsWith(".") || spec.startsWith("@/")) continue;
    // "framer-motion/dist/x" and "@scope/pkg/sub" both reduce to the package.
    const parts = spec.split("/");
    found.add(spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
  }
  return [...found].sort();
}

/** The name of the component a file exports, or null when it exports none. */
export function exportedComponentName(source: string): string | null {
  const patterns = [
    /export\s+default\s+function\s+([A-Z]\w*)/,
    /export\s+function\s+([A-Z]\w*)/,
    /export\s+const\s+([A-Z]\w*)\s*[:=]/,
    /export\s+default\s+([A-Z]\w*)\s*;/,
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function summarise(name: string, kind: ComponentKind, source: string): string {
  const notes: string[] = [];
  if (/framer-motion|motion\./.test(source)) notes.push("animated");
  if (/whileInView/.test(source)) notes.push("reveals on scroll");
  if (/onMouseMove|--mouse-/.test(source)) notes.push("follows the cursor");
  if (/grid-cols-/.test(source)) notes.push("grid layout");
  if (/backdrop-blur/.test(source)) notes.push("blurred backdrop");
  return `${name} - a ${kind} component${notes.length ? `, ${notes.join(", ")}` : ""}.`;
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex");

/**
 * Files worth remembering: the ones the agent wrote as components.
 *
 * app/components/ only - app/page.tsx is a whole page, and components/ui/ is
 * unmodified shadcn, which every workspace already has and which would just
 * be noise in a memory of what this user's builds produced.
 */
const COMPONENT_PATH = /(^|\/)app\/components\/[^/]+\.tsx$/;

/** Too small to be worth keeping, or too big to be worth pasting back in. */
const MIN_CHARS = 200;
const MAX_CHARS = 8000;

export interface HarvestResult {
  saved: number;
  skipped: number;
}

export async function harvestComponents(args: {
  userId: string;
  projectId: string;
  files: Record<string, string>;
  styleKey?: string | null;
}): Promise<HarvestResult> {
  let saved = 0;
  let skipped = 0;

  for (const [file, source] of Object.entries(args.files)) {
    const clean = file.replace(/\\/g, "/").replace(/^\/?home\/user\//, "");
    if (!COMPONENT_PATH.test(clean)) continue;
    if (source.length < MIN_CHARS || source.length > MAX_CHARS) {
      skipped += 1;
      continue;
    }

    const name = exportedComponentName(source);
    if (!name) {
      skipped += 1;
      continue;
    }

    const kind = classifyComponent(name, source);
    try {
      await prisma.savedComponent.upsert({
        where: { userId_sourceHash: { userId: args.userId, sourceHash: hash(source) } },
        // Already known: only the provenance moves forward, so an identical
        // component built twice does not become two rows.
        update: { projectId: args.projectId, name, kind },
        create: {
          userId: args.userId,
          projectId: args.projectId,
          name,
          kind,
          summary: summarise(name, kind, source),
          source,
          styleKey: args.styleKey ?? null,
          deps: JSON.stringify(componentDeps(source)),
          sourceHash: hash(source),
        },
      });
      saved += 1;
    } catch {
      // A memory that fails to record must never fail the build that produced it.
      skipped += 1;
    }
  }

  return { saved, skipped };
}

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "for", "with", "that", "this", "component",
  "make", "build", "add", "create", "some", "like", "into", "from",
]);

export function queryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t));
}

/**
 * Scores one component against a query.
 *
 * The name and kind are weighted far above the source: a query for "marquee"
 * should find the component called Marquee, not every file that happens to
 * mention the word in a comment.
 */
export function scoreComponent(
  component: {
    name: string;
    kind: string;
    summary: string;
    source: string;
    usedCount: number;
    pinned?: boolean;
  },
  terms: string[],
): number {
  if (!terms.length) return 0;
  const name = component.name.toLowerCase();
  const summary = component.summary.toLowerCase();
  const source = component.source.toLowerCase();

  let score = 0;
  for (const term of terms) {
    if (component.kind === term) score += 10;
    if (name.includes(term)) score += 6;
    if (summary.includes(term)) score += 2;
    if (source.includes(term)) score += 1;
  }
  if (score === 0) return 0;

  // A component that has already been reused is mild evidence it was good; one
  // the user pinned is a direct instruction, so it outranks a merely popular
  // one - but it still never surfaces for a query it does not match at all.
  return score + Math.min(component.usedCount, 3) * 0.5 + (component.pinned ? 5 : 0);
}

export interface FoundComponent {
  id: string;
  name: string;
  kind: string;
  summary: string;
  source: string;
  deps: string[];
}

export async function searchComponents(args: {
  userId: string;
  query: string;
  limit?: number;
}): Promise<FoundComponent[]> {
  const terms = queryTerms(args.query);
  if (!terms.length) return [];

  // Small corpus by construction (one user's components), so it is read whole
  // and scored in memory rather than pushed into SQL that SQLite would only
  // answer with LIKE anyway.
  const rows = await prisma.savedComponent.findMany({
    where: { userId: args.userId },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });

  return rows
    .map((row) => ({ row, score: scoreComponent(row, terms) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, args.limit ?? 2)
    .map(({ row }) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      summary: row.summary,
      source: row.source,
      deps: JSON.parse(row.deps || "[]") as string[],
    }));
}

/** Records that a saved component was handed to an agent. */
export async function markComponentUsed(id: string): Promise<void> {
  try {
    await prisma.savedComponent.update({
      where: { id },
      data: { usedCount: { increment: 1 } },
    });
  } catch {
    // Usage counting is a ranking hint, never a reason to fail a build.
  }
}

/** How many components this user has kept, by kind - for the prompt section. */
export async function componentMemorySummary(userId: string): Promise<string> {
  const rows = await prisma.savedComponent.groupBy({
    by: ["kind"],
    where: { userId },
    _count: { kind: true },
  });
  if (!rows.length) return "";
  return rows
    .sort((a, b) => b._count.kind - a._count.kind)
    .map((r) => `${r.kind} (${r._count.kind})`)
    .join(", ");
}
