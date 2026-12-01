import { createAgent } from "@inngest/agent-kit";

import { appendTrace } from "@/lib/call-trace";
import { chunkText, retrieve, type DocumentChunk } from "@/lib/documents";
import { currentProjectId, currentRunId, noteActivity } from "@/lib/run-context";
import { fetchPublicText, readPublicPage } from "@/lib/web-read";
import { QUERY_PLANNER_PROMPT, RESEARCH_WRITER_PROMPT } from "@/prompt-chat-teams";

import { askAgent, checkFooter, writeAndCheck } from "./cited-writing";

/**
 * Research: a question goes to a query planner, keyless search, a reader, a
 * writer that cites every sentence, and a claim check in code.
 *
 *   query-planner  (1 request)  2-4 search queries
 *   search         (code)       Wikipedia and arXiv - no key, no account -
 *                               plus a SearXNG instance if SEARXNG_URL is set
 *   reader         (code)       each source split into passages, the best ones
 *                               for the question picked with BM25
 *   research-writer (1 request) the answer, every factual sentence ending [S#]
 *   claim check    (code)       src/lib/claim-check.ts
 *   fact-reviser   (0-1)        only when a sentence is not in its source
 *
 * Two to three requests per answer. Nothing is searched in local-only mode or
 * when the eval runner turns online services off.
 */

type Model = Parameters<typeof createAgent>[0]["model"];

export interface Source {
  id: string;
  title: string;
  url: string;
  kind: "wikipedia" | "arxiv" | "web";
  text: string;
}

const UA = { "User-Agent": "PixeResearch/1.0 (local research assistant)" };
const MAX_SOURCES = 8;
const PASSAGE_BUDGET = 12_000;

const json = async <T>(url: string): Promise<T> => JSON.parse((await fetchPublicText(url, { accept: "application/json" })).body) as T;

export async function searchWikipedia(query: string, limit = 3): Promise<Omit<Source, "id">[]> {
  const q = encodeURIComponent(query);
  const found = await json<{ query?: { search?: { title: string }[] } }>(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${q}&srlimit=${limit}&format=json&utf8=1`,
  );
  const titles = (found.query?.search ?? []).map((s) => s.title);
  if (!titles.length) return [];
  const pages = await json<{ query?: { pages?: Record<string, { title: string; extract?: string }> } }>(
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exlimit=${titles.length}&titles=${encodeURIComponent(titles.join("|"))}&format=json&utf8=1`,
  );
  return Object.values(pages.query?.pages ?? {})
    .filter((p) => p.extract && p.extract.length > 200)
    .map((p) => ({
      title: `${p.title} (Wikipedia)`,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
      kind: "wikipedia" as const,
      text: p.extract!.slice(0, 60_000),
    }));
}

export function parseArxiv(xml: string): Omit<Source, "id">[] {
  const unxml = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  return (xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? []).map((e) => {
    const title = unxml(/<title>([\s\S]*?)<\/title>/.exec(e)?.[1] ?? "arXiv paper");
    const summary = unxml(/<summary>([\s\S]*?)<\/summary>/.exec(e)?.[1] ?? "");
    const id = unxml(/<id>([\s\S]*?)<\/id>/.exec(e)?.[1] ?? "");
    const published = unxml(/<published>([\s\S]*?)<\/published>/.exec(e)?.[1] ?? "").slice(0, 10);
    return { title: `${title} (arXiv${published ? `, ${published}` : ""})`, url: id, kind: "arxiv" as const, text: `${title}. ${summary}` };
  });
}

export async function searchArxiv(query: string, limit = 3): Promise<Omit<Source, "id">[]> {
  const { body } = await fetchPublicText(
    `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${limit}`,
    { accept: "application/atom+xml" },
  );
  return parseArxiv(body).filter((s) => s.text.length > 100);
}

/** A self-hosted SearXNG - the only general web search with no key. Its results are fetched and read. */
export async function searchSearxng(query: string, limit = 3): Promise<Omit<Source, "id">[]> {
  const base = process.env.SEARXNG_URL?.replace(/\/+$/, "");
  if (!base) return [];
  // The instance itself is the user's (often on localhost), so it is not put through the public-address check.
  const res = await fetch(`${base}/search?q=${encodeURIComponent(query)}&format=json`, { headers: UA, signal: AbortSignal.timeout(10_000) });
  const data = (await res.json()) as { results?: { url: string; title: string }[] };
  const out: Omit<Source, "id">[] = [];
  for (const r of (data.results ?? []).slice(0, limit)) {
    try {
      const page = await readPublicPage(r.url);
      out.push({ title: r.title || page.title, url: page.url.toString(), kind: "web", text: page.text.slice(0, 60_000) });
    } catch {
      // A page that will not load is skipped; the others still count.
    }
  }
  return out;
}

export function researchAvailable(localOnly: boolean): string | null {
  if (localOnly) return "Research looks things up on the web, and this account is in local-only mode, so nothing may leave this machine.";
  if (process.env.PIXE_NO_EXTERNAL_SERVICES === "true") return "Research is switched off here (online services are disabled).";
  return null;
}

/** The passages each source contributes, labelled by source, within the budget. */
export function readSources(sources: Source[], questions: string[]): { block: string; checkable: { id: string; text: string }[] } {
  const docs = sources.map((s) => ({ name: s.id, chunks: chunkText(s.text) as DocumentChunk[] }));
  const picked = new Map<string, Set<string>>();
  for (const q of questions) {
    for (const p of retrieve(docs, q, 8)) {
      const set = picked.get(p.documentName) ?? new Set<string>();
      set.add(p.text);
      picked.set(p.documentName, set);
    }
  }
  const checkable: { id: string; text: string }[] = [];
  const parts: string[] = [];
  let used = 0;
  for (const s of sources) {
    const passages = [...(picked.get(s.id) ?? [])].slice(0, 3);
    if (!passages.length) continue;
    const body = passages.join("\n…\n");
    if (used + body.length > PASSAGE_BUDGET && parts.length) break;
    used += body.length;
    checkable.push({ id: s.id, text: body });
    parts.push(`[${s.id}] ${s.title}\n${body}`);
  }
  return { block: parts.join("\n\n"), checkable };
}

export async function runResearch(input: { question: string; conversation: string; model: Model; localOnly: boolean }): Promise<{ ok: boolean; reply: string }> {
  const unavailable = researchAvailable(input.localOnly);
  if (unavailable) return { ok: false, reply: unavailable };

  await noteActivity("plan", "Planning the search");
  const planned = await askAgent(
    "query-planner",
    QUERY_PLANNER_PROMPT,
    input.model,
    (input.conversation ? `Conversation so far:\n${input.conversation}\n\n` : "") + `Question: ${input.question}`,
  ).catch(() => "");
  const queries = [...new Set(planned.split("\n").map((l) => l.replace(/^[-*\d.)\s"]+|"$/g, "").trim()).filter((l) => l.length > 2))].slice(0, 4);
  if (!queries.length) queries.push(input.question.slice(0, 200));

  await noteActivity("explore", "Searching", queries.join(" | "));
  const found: Omit<Source, "id">[] = [];
  const settled = await Promise.allSettled(queries.flatMap((q) => [searchWikipedia(q, 2), searchArxiv(q, 2), searchSearxng(q, 2)]));
  for (const r of settled) if (r.status === "fulfilled") found.push(...r.value);
  const seen = new Set<string>();
  const sources: Source[] = [];
  for (const s of found) {
    if (seen.has(s.url) || sources.length >= MAX_SOURCES) continue;
    seen.add(s.url);
    sources.push({ ...s, id: `S${sources.length + 1}` });
  }
  appendTrace(currentProjectId(), currentRunId(), {
    kind: "note",
    agent: "search",
    label: sources.length ? "gate: search found sources" : "gate: search found nothing",
    detail: `${queries.length} queries, ${sources.length} sources (${[...new Set(sources.map((s) => s.kind))].join(", ") || "none"})`,
  });
  if (!sources.length) {
    return { ok: false, reply: `I searched for ${queries.map((q) => `"${q}"`).join(", ")} and found no usable sources, so I won't answer from memory. Try different wording, or ask without research.` };
  }

  await noteActivity("explore", "Reading the sources", `${sources.length} found`);
  const { block, checkable } = readSources(sources, [input.question, ...queries]);
  appendTrace(currentProjectId(), currentRunId(), {
    kind: "note",
    agent: "reader",
    label: "gate: reader picked passages",
    detail: `${checkable.length} of ${sources.length} sources had passages relevant to the question`,
  });

  const { text, report, revised } = await writeAndCheck({
    writer: { name: "research-writer", system: RESEARCH_WRITER_PROMPT },
    model: input.model,
    input: `Question: ${input.question}\n\nSources:\n${block}`,
    sources: checkable,
    sourceBlock: block,
  });

  const used = sources.filter((s) => checkable.some((c) => c.id === s.id));
  const list = used.map((s) => `[${s.id}] ${s.title} - ${s.url}`).join("\n");
  return { ok: true, reply: `${text}\n\nSources:\n${list}\n\n---\n${checkFooter(report, revised)}` };
}
