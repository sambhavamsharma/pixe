import { createTool, type Tool } from "@inngest/agent-kit";
import { z } from "zod";

import {
  componentMemorySummary,
  markComponentUsed,
  searchComponents,
} from "@/lib/component-memory";
import prisma from "@/lib/db";
import { toolParams } from "@/lib/tool-schema";

/**
 * The website agents' access to components this user's earlier builds
 * produced - see src/lib/component-memory.ts for why this exists.
 *
 * Shaped exactly like getComponentSource() in src/agent/component-source.ts:
 * tools plus a matching prompt section, where the prompt never mentions a
 * tool that is not actually attached. The difference is the corpus. That one
 * searches public registries; this one searches what this account has already
 * built and kept, so the prompt is explicit that these are the user's own
 * components and may be pasted in and adapted rather than merely studied.
 *
 * Returns no tool at all when the memory is empty. A findSavedComponent that
 * can only ever answer "nothing found" is worse than absent: with a small
 * model it burns a router turn to learn nothing.
 */

export interface ComponentMemory {
  tools: Tool.Any[];
  prompt: string;
}

const MAX_SOURCE_CHARS = 6000;

function section(inventory: string): string {
  return [
    "",
    "## Components you have built before",
    "",
    `This account has kept: ${inventory}.`,
    "",
    "Call findSavedComponent before writing any of these from scratch. It",
    "returns the full source of the closest match. Paste it in and adapt it -",
    "rename it, change its copy, colours and spacing to suit this project -",
    "rather than starting over. A component that already works is worth more",
    "than a new one that might.",
    "",
    "If nothing matches, write it fresh; the tool answering with nothing is",
    "an ordinary outcome, not an error.",
  ].join("\n");
}

/** Total source pasted for starter components, so a starter cannot crowd out the brief. */
const STARTER_BUDGET_CHARS = 12_000;

/**
 * The components a site was started from, with their source, for its first
 * build.
 *
 * Pasted in rather than left to findSavedComponent: the user chose these
 * exact components, and a small model given a tool it may or may not call
 * might build something else entirely. Bounded; a component past the budget
 * is named instead, and the tool fetches it by that name.
 */
export async function starterSection(userId: string, ids: string[]): Promise<string> {
  if (!ids.length) return "";
  const rows = await prisma.savedComponent.findMany({
    // userId again here, not only at creation: the ids are stored on the
    // project, and this is where their source is read.
    where: { id: { in: ids }, userId },
    select: { id: true, name: true, kind: true, summary: true, source: true, deps: true },
  });
  if (!rows.length) return "";

  // In the order the user chose them.
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));

  const parts: string[] = [
    "",
    "## Start from these components",
    "",
    "The user started this site from components they saved and pinned. Build",
    "the site AROUND them: use each one in a fitting place, keep how it works,",
    "and adapt its copy, colours and spacing to this project. Do not replace",
    "one with a component of your own.",
  ];
  let used = 0;
  const deferred: string[] = [];
  for (const row of rows) {
    const deps = JSON.parse(row.deps || "[]") as string[];
    const block = [
      "",
      `### ${row.name} (${row.kind})`,
      row.summary,
      deps.length ? `Imports: ${deps.join(", ")}.` : "",
      "```tsx",
      row.source.slice(0, MAX_SOURCE_CHARS),
      "```",
    ]
      .filter(Boolean)
      .join("\n");
    if (used + block.length > STARTER_BUDGET_CHARS) {
      deferred.push(row.name);
      continue;
    }
    parts.push(block);
    used += block.length;
    await markComponentUsed(row.id);
  }
  if (deferred.length) {
    parts.push(
      "",
      `Also use: ${deferred.join(", ")} - fetch each with findSavedComponent using its name.`,
    );
  }
  return parts.join("\n");
}

export async function getComponentMemory(
  userId: string | null,
  starterIds: string[] = [],
): Promise<ComponentMemory> {
  if (!userId) return { tools: [], prompt: "" };

  const starters = await starterSection(userId, starterIds).catch(() => "");
  const inventory = await componentMemorySummary(userId).catch(() => "");
  if (!inventory) return { tools: [], prompt: starters };

  const findSavedComponent = createTool({
    name: "findSavedComponent",
    description:
      "Search components you built in earlier projects and return the closest match's full source, to paste in and adapt. Query with the kind of thing you need, e.g. 'marquee logo strip' or 'faq accordion'.",
    parameters: toolParams({
      query: z.string().describe("What the component should do, in a few words."),
    }),
    handler: async ({ query }: { query: string }) => {
      const found = await searchComponents({ userId, query, limit: 1 });
      if (!found.length) {
        return "Nothing saved matches that. Write it from scratch.";
      }

      const component = found[0];
      await markComponentUsed(component.id);

      const deps = component.deps.length
        ? `Imports: ${component.deps.join(", ")}.`
        : "No package imports.";

      return [
        `${component.summary} ${deps}`,
        "",
        "Adapt this rather than copying it verbatim - the copy, colours and",
        "spacing should match this project.",
        "",
        "```tsx",
        component.source.slice(0, MAX_SOURCE_CHARS),
        "```",
      ].join("\n");
    },
  });

  return { tools: [findSavedComponent], prompt: starters + section(inventory) };
}
