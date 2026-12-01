import fs from "node:fs";
import path from "node:path";

import { createAgent } from "@inngest/agent-kit";

import { passageLabel, retrieve, spreadPassages, type DocumentChunk, type RetrievedPassage } from "@/lib/documents";
import { projectDataDir } from "@/lib/data-files";
import { noteActivity } from "@/lib/run-context";
import { DOC_WRITER_PROMPT, OUTLINE_PROMPT } from "@/prompt-chat-teams";

import { askAgent, checkFooter, writeAndCheck } from "./cited-writing";

/**
 * Docs: a written deliverable - a brief, a report, an FAQ - from the person's
 * uploaded documents, with every sentence traceable to a passage.
 *
 *   outline-agent (1 request)  title and sections, from an overview of the uploads
 *   retrieval     (code)       the passages each section needs (BM25, no key)
 *   doc-writer    (1 request)  the document, every factual sentence ending [D#]
 *   claim check   (code)       each sentence against the passage it cites
 *   fact-reviser  (0-1)        only when one is not in its passage
 *
 * The finished document is also saved as markdown for download.
 */

type Model = Parameters<typeof createAgent>[0]["model"];

const PASSAGE_BUDGET = 14_000;

export async function runDocsWriter(input: {
  projectId: string;
  request: string;
  conversation: string;
  documents: { name: string; chunks: DocumentChunk[] }[];
  model: Model;
}): Promise<{ ok: boolean; reply: string }> {
  const docs = input.documents.filter((d) => d.chunks.length);
  if (!docs.length) {
    return { ok: false, reply: "Writing a document from your material needs something to write from - attach a PDF, Word document or text file first." };
  }

  await noteActivity("plan", "Outlining the document");
  const overview = spreadPassages(docs, 8)
    .map((p) => `--- ${passageLabel(p)} ---\n${p.text.slice(0, 900)}`)
    .join("\n\n");
  const outline = await askAgent(
    "outline-agent",
    OUTLINE_PROMPT,
    input.model,
    (input.conversation ? `Conversation so far:\n${input.conversation}\n\n` : "") + `Request: ${input.request}\n\nOverview of the material:\n${overview}`,
  );
  const sections = outline
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("# "));
  if (!sections.length) return { ok: false, reply: "I could not plan that document. Try saying what kind of document you want and what it is for." };

  // The passages each section needs, de-duplicated, labelled D1..Dn.
  const chosen: RetrievedPassage[] = [];
  const key = (p: RetrievedPassage) => `${p.documentName}|${p.text.slice(0, 80)}`;
  const seen = new Set<string>();
  let used = 0;
  for (const q of [input.request, ...sections]) {
    for (const p of retrieve(docs, q, 4)) {
      if (seen.has(key(p)) || used + p.text.length > PASSAGE_BUDGET) continue;
      seen.add(key(p));
      used += p.text.length;
      chosen.push(p);
    }
  }
  if (!chosen.length) chosen.push(...spreadPassages(docs, 6));
  const labelled = chosen.map((p, i) => ({ id: `D${i + 1}`, passage: p }));
  const block = labelled.map(({ id, passage }) => `[${id}] ${passageLabel(passage)}\n${passage.text}`).join("\n\n");
  await noteActivity("explore", "Gathered passages", `${labelled.length} from ${docs.length} document${docs.length === 1 ? "" : "s"}`);

  const { text, report, revised } = await writeAndCheck({
    writer: { name: "doc-writer", system: DOC_WRITER_PROMPT },
    model: input.model,
    input: `Request: ${input.request}\n\nOutline:\n${outline}\n\nPassages:\n${block}`,
    sources: labelled.map(({ id, passage }) => ({ id, text: passage.text })),
    sourceBlock: block,
  });

  const cited = new Set([...text.matchAll(/\[(D\d+)\]/g)].map((m) => m[1]));
  const refs = labelled.filter((l) => cited.has(l.id)).map((l) => `[${l.id}] ${passageLabel(l.passage)}`).join("\n");

  // Saved for download, with its references.
  const runKey = `doc-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const dir = path.join(projectDataDir(input.projectId), "runs", runKey);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "document.md"), `${text}\n\n## References\n\n${refs.replace(/\n/g, "\n\n")}\n`);

  return {
    ok: true,
    reply: `${text}\n\nReferences:\n${refs || "(none cited)"}\n\n---\n${checkFooter(report, revised)} [[file:${runKey}/document.md]]`,
  };
}
