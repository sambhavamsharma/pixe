import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createTool, Tool } from "@inngest/agent-kit";
import { z } from "zod";

import { toolParams } from "@/lib/tool-schema";

/**
 * Real component search for the website-generation agents, from two sources:
 *
 *  - 21st.dev, via its MCP server - general-purpose UI patterns (pricing
 *    tables, forms, nav bars) plus brand logos. Needs TWENTYFIRST_API_KEY.
 *  - Componentry, via its public shadcn registry - animated/visual flourishes
 *    (hero backgrounds, cursor effects, text reveals, dock/carousel UI). No
 *    key needed at all, so it's always on.
 *
 * agent-kit supports attaching a whole MCP server natively (mcpServers on
 * Agent.Constructor - confirmed against its compiled source), which would
 * have been far less code for the 21st half. It's deliberately NOT used: a
 * live query against 21st's server (see the smoke test this was verified
 * with) returned 30+ tools, most of them account-management for the KEY
 * OWNER's own 21st.dev profile - delete_component, delete_theme,
 * edit_profile, upload_profile_media, submit_component, and more. Attaching
 * the whole server would hand an autonomous website-building agent the
 * ability to delete or modify the key owner's published content, not just
 * search for inspiration. Instead, exactly three read-only, side-effect-free
 * tools are hand-wrapped for 21st below; everything else it exposes is simply
 * never reachable from a generation run. Componentry has no such surface -
 * its registry is plain public JSON, fetched directly with no client library.
 */

// --- 21st.dev -----------------------------------------------------------

let clientPromise: Promise<Client> | null = null;

/** One shared connection per process, connected lazily on first real use. */
function getClient(apiKey: string): Promise<Client> {
  if (!clientPromise) {
    clientPromise = (async () => {
      const transport = new StreamableHTTPClientTransport(new URL("https://21st.dev/api/mcp"), {
        requestInit: { headers: { "x-api-key": apiKey } },
      });
      const client = new Client({ name: "pixe", version: "1.0.0" }, { capabilities: {} });
      await client.connect(transport);
      return client;
    })();
    // A failed connection must not poison every later call in the run - the
    // next tool invocation gets a fresh attempt instead of a cached rejection.
    clientPromise.catch(() => {
      clientPromise = null;
    });
  }
  return clientPromise;
}

/**
 * 21st's own response text tells the model to call its tools by their
 * upstream names (e.g. "get the code: get_component({ id: 123 })"), but the
 * model only has the wrapped names below in its tool list - rewritten so the
 * tool's own documentation-in-output doesn't point at a name that doesn't
 * exist for this caller.
 */
const UPSTREAM_TO_WRAPPED: Record<string, string> = {
  get_component: "get21stComponent",
  search: "search21stComponents",
  search_logo: "search21stLogo",
};

function rewriteToolNames(text: string): string {
  let out = text;
  for (const [upstream, wrapped] of Object.entries(UPSTREAM_TO_WRAPPED)) {
    out = out.replaceAll(`${upstream}(`, `${wrapped}(`);
  }
  return out;
}

async function callTwentyFirst(apiKey: string, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const client = await getClient(apiKey);
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text?: string }[] | undefined;
    const text = content?.find((c) => c.type === "text")?.text;
    return text ? rewriteToolNames(text) : "No result.";
  } catch (e) {
    return `21st.dev search is unavailable right now (${(e as Error)?.message ?? "unknown error"}). Continue with plain Tailwind instead.`;
  }
}

function getTwentyFirstTools(): Tool.Any[] {
  const apiKey = process.env.TWENTYFIRST_API_KEY?.trim();
  if (!apiKey) return [];

  const search = createTool({
    name: "search21stComponents",
    description:
      "Search 21st.dev for a real, proven UI component (or theme/template) by description. Returns lightweight metadata only - use get21stComponent with the returned id to fetch actual code.",
    parameters: toolParams({
      query: z.string().describe("What you need, e.g. 'pricing table with monthly/yearly toggle'"),
      type: z.enum(["component", "theme", "template", "all"]).nullable().describe("Which catalog to search, or null for all"),
    }),
    handler: (args: { query: string; type: string | null }) =>
      callTwentyFirst(apiKey, "search", { query: args.query, type: args.type ?? "all", limit: 8 }),
  });

  const getComponent = createTool({
    name: "get21stComponent",
    description:
      "Fetch the full source code and install command for one component found via search21stComponents. Pass the numeric id from a search result.",
    parameters: toolParams({ id: z.number().describe("The demo id from a search21stComponents result") }),
    handler: (args: { id: number }) => callTwentyFirst(apiKey, "get_component", { id: args.id }),
  });

  const searchLogo = createTool({
    name: "search21stLogo",
    description:
      "Find a real brand/company SVG logo by name (e.g. 'discord', 'vercel'). Returns a URL to the raw SVG markup - fetch it rather than hand-drawing a brand mark.",
    parameters: toolParams({ query: z.string().describe("The brand or product name") }),
    handler: (args: { query: string }) => callTwentyFirst(apiKey, "search_logo", { query: args.query, limit: 5 }),
  });

  return [search, getComponent, searchLogo];
}

// --- Componentry ----------------------------------------------------------

const COMPONENTRY_REGISTRY_URL = "https://componentry.dev/r";
/** Fetch timeouts - a slow/unreachable registry must degrade, not hang a turn. */
const FETCH_TIMEOUT_MS = 10_000;

interface ComponentryRegistryItem {
  name: string;
  type?: string;
}

interface ComponentryComponent {
  name: string;
  description?: string;
  dependencies?: string[];
  registryDependencies?: string[];
  files?: { path: string; content: string; type?: string }[];
}

/** The full catalog rarely changes - cached per process, refreshed on restart. */
let registryCache: ComponentryRegistryItem[] | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function getComponentryRegistry(): Promise<ComponentryRegistryItem[]> {
  if (!registryCache) {
    const data = await fetchJson<{ items: ComponentryRegistryItem[] }>(`${COMPONENTRY_REGISTRY_URL}/registry.json`);
    registryCache = data.items;
  }
  return registryCache;
}

/** Simple keyword-overlap ranking against hyphenated slugs - no description field exists in the index itself. */
function rankBySlugMatch(items: ComponentryRegistryItem[], query: string, limit: number): ComponentryRegistryItem[] {
  const words = query.toLowerCase().split(/\W+/).filter(Boolean);
  const scored = items.map((item) => {
    const slugWords = item.name.split("-");
    const score = words.reduce(
      (acc, w) => acc + (slugWords.some((sw) => sw.includes(w) || w.includes(sw)) ? 1 : 0),
      0,
    );
    return { item, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.item);
}

async function searchComponentryImpl(query: string): Promise<string> {
  try {
    const registry = await getComponentryRegistry();
    let candidates = rankBySlugMatch(registry, query, 6);
    // A query that shares no word with any slug (e.g. a full sentence) still
    // deserves a result - fall back to a handful of items rather than none.
    if (candidates.length === 0) candidates = registry.slice(0, 6);

    // Fetch real descriptions for just the shortlist, not the whole catalog.
    const detailed = await Promise.all(
      candidates.map((c) =>
        fetchJson<ComponentryComponent>(`${COMPONENTRY_REGISTRY_URL}/${c.name}.json`).catch(() => null),
      ),
    );

    const lines = detailed
      .filter((d): d is ComponentryComponent => d !== null)
      .map((d) => `- ${d.name}: ${d.description ?? "(no description)"} — get with getComponentryComponent({ name: "${d.name}" })`);

    if (lines.length === 0) return "No matching Componentry component found. Continue with plain Tailwind instead.";
    return `Componentry results for "${query}":\n${lines.join("\n")}`;
  } catch (e) {
    return `Componentry is unavailable right now (${(e as Error)?.message ?? "unknown error"}). Continue with plain Tailwind instead.`;
  }
}

async function getComponentryComponentImpl(name: string): Promise<string> {
  try {
    const data = await fetchJson<ComponentryComponent>(`${COMPONENTRY_REGISTRY_URL}/${name}.json`);
    if (!data.files?.length) return `Componentry returned no files for "${name}". Continue with plain Tailwind instead.`;

    const parts = [
      `# ${data.name}${data.description ? ` — ${data.description}` : ""}`,
      data.dependencies?.length ? `npm dependencies: ${data.dependencies.join(", ")}` : "",
      "",
      ...data.files.map((f) => `## File: ${f.path}\n\`\`\`tsx\n${f.content}\n\`\`\``),
    ];
    return parts.filter(Boolean).join("\n");
  } catch (e) {
    return `Could not fetch Componentry component "${name}" (${(e as Error)?.message ?? "unknown error"}). Continue with plain Tailwind instead.`;
  }
}

/** No API key, no auth - Componentry's registry is public JSON, so this is always on. */
function getComponentryTools(): Tool.Any[] {
  const search = createTool({
    name: "searchComponentry",
    description:
      "Search Componentry for a real, animated UI component by description (hero backgrounds, cursor/scroll effects, text reveals, docks, carousels). Returns names + descriptions - use getComponentryComponent with the name you want.",
    parameters: toolParams({ query: z.string().describe("What you need, e.g. 'animated hero background'") }),
    handler: (args: { query: string }) => searchComponentryImpl(args.query),
  });

  const getComponent = createTool({
    name: "getComponentryComponent",
    description:
      "Fetch the full source code for one Componentry component. Pass the exact name from a searchComponentry result.",
    parameters: toolParams({ name: z.string().describe("The component slug from a searchComponentry result, e.g. 'magnetic-dock'") }),
    handler: (args: { name: string }) => getComponentryComponentImpl(args.name),
  });

  return [search, getComponent];
}

// --- Combined surface -------------------------------------------------------

const TWENTY_FIRST_SECTION = `- search21stComponents / get21stComponent / search21stLogo (21st.dev) -
  the first reference for the site's main design pattern, including animated
  heroes, interactive galleries, glass surfaces, navigation and forms.`;

const COMPONENTRY_SECTION = `- searchComponentry / getComponentryComponent (Componentry) - animated,
  visual-flourish components: hero backgrounds, cursor/scroll effects, text
  reveals, docks, carousels, keyboards, particle effects. Reach for this when
  the Design Brief calls for something with real motion or visual personality
  rather than a static section.`;

function buildPrompt(sections: string[]): string {
  const plural = sections.length > 1;
  return `
Real component search is available${plural ? " from " + sections.length + " libraries" : ""}.
For a new visual feature, search for a single reference whose layout and interaction fit the task. Use the design brief to adapt it to the project.

${sections.join("\n")}

Skip ${plural ? "these" : "it"} for trivial elements (a button, a heading) or
anything the Design Brief below already specifies precisely enough to just
write directly.

When you use a fetched component:
- Search first, then fetch the specific one you want by id/name.
- Fetched source is reference material. Inspect it before using any part.
  Reuse only code with a compatible license, preserve attribution, and adapt
  the selected interaction to this project's layout, content, and dependencies.
- IGNORE any "install: npx shadcn@latest add ...?api_key=..." line in a 21st
  response - that command needs a key that is not available in this sandbox
  and will just fail. The actual code you need is already in the same
  response.
- Adapt the code to THIS project's design system - replace its hardcoded
  colors/fonts with the accent and type scale from the Design Brief. A
  foreign palette sitting in an otherwise consistent site is worse than not
  using it.
- If a result lists real npm package dependencies, install those via the
  terminal tool before importing them.
- Never let a fetched component contradict the Design Brief's anti-patterns.
- If a search or fetch comes back unavailable, just continue with plain
  Tailwind - it is not a required step.
`;
}

export interface ComponentSource {
  tools: Tool.Any[];
  /** Only ever mentions tools actually present in `tools` above - never a dangling reference to an unconfigured source. */
  prompt: string;
}

/**
 * The tools (and matching prompt section) exposed to codeAgent/scaffoldAgent/
 * designAgent. Componentry's two are always present (no key needed); 21st's
 * three are present only when TWENTYFIRST_API_KEY is set - and the prompt
 * text is built to match exactly, so a key-less setup never tells the model
 * about a search21st* tool that isn't actually in its tool list. Either way,
 * agents simply build with plain Tailwind when a call fails or neither source
 * is configured - see each source's own error handling above.
 */
export function getComponentSource(): ComponentSource {
  const twentyFirst = getTwentyFirstTools();
  const componentry = getComponentryTools();
  const tools = [...twentyFirst, ...componentry];

  const sections = [
    ...(twentyFirst.length ? [TWENTY_FIRST_SECTION] : []),
    ...(componentry.length ? [COMPONENTRY_SECTION] : []),
  ];

  return { tools, prompt: sections.length ? buildPrompt(sections) : "" };
}
