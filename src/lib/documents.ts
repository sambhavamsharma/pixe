/**
 * Reading documents, and finding the part of one that answers a question.
 *
 * Deliberately has no model in it. Retrieval here is lexical - BM25 over
 * passages - which means uploading a document and asking about it costs
 * nothing, needs no embedding service and no API key, and works offline. The
 * only model involved is the one already answering in chat, and it only ever
 * sees the handful of passages this picks out.
 *
 * An embedding model would retrieve better on paraphrases. It would also mean
 * a few hundred megabytes downloaded on first use and a second inference
 * before every answer, which on a machine already sharing its memory with a
 * local LLM is the wrong trade. BM25 is strong on exactly the questions people
 * ask a document - names, numbers, terms that appear in it - and when it has
 * nothing, saying so is better than a confident paraphrase of the wrong page.
 */

export interface DocumentChunk {
  /** Position in the document, so passages can be shown in reading order. */
  i: number;
  text: string;
  /**
   * The heading this passage sits under.
   *
   * Kept because a document's structure is part of its meaning: "Fees and
   * Payment" tells you what a passage is about even when the passage itself
   * never repeats the word. It is searched along with the body and shown with
   * the answer, so a reply can say which section it came from.
   */
  heading?: string;
  /** 1-based page, when the source had pages. Lets an answer cite one. */
  page?: number;
}

export interface ExtractedDocument {
  kind: "pdf" | "docx" | "text";
  text: string;
  /** Per-page text, when the format has pages. Lets a passage cite one. */
  pages?: string[];
}

/** Roughly a page of prose. Big enough to hold an answer, small enough to aim. */
const CHUNK_CHARS = 1_100;
const CHUNK_OVERLAP = 180;

/**
 * Does this line announce a section rather than say something?
 *
 * Deliberately conservative. A false positive mislabels a passage, which is
 * worse than missing a heading - so a line has to be short, unpunctuated, and
 * shaped like a title: a markdown heading, a numbered clause, an all-capitals
 * line, or something opening with a structural word.
 */
const isHeading = (line: string): boolean => {
  const t = line.trim();
  if (!t || t.length > 90) return false;
  // Prose ends in punctuation; titles do not.
  if (/[.;,:!?]$/.test(t) && !/^#{1,6}\s/.test(t)) return false;

  if (/^#{1,6}\s+\S/.test(t)) return true;
  if (/^\d+(\.\d+)*[.)]?\s+\S/.test(t)) return true;
  if (/^(chapter|section|unit|part|appendix|annexure|schedule)\b/i.test(t)) {
    return true;
  }
  // ALL CAPS, with enough letters to not be an acronym on its own line.
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length > 3 && t === t.toUpperCase() && /[A-Z]/.test(t)) return true;

  return false;
};

/**
 * Break a block wherever a heading appears inside it, not only at its start.
 *
 * Text pulled out of a PDF often has no blank lines at all - a slide deck came
 * through as a single 119-line block - so structure that is obvious on the page
 * is invisible to a paragraph split. Cutting at heading lines recovers it, and
 * costs nothing on a document that was already paragraphed, where a heading
 * sits at the start of its block anyway.
 */
const splitOnHeadings = (block: string): string[] => {
  const lines = block.split("\n");
  const out: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    // A heading only starts a new section if something precedes it; otherwise
    // it is already this block's own title.
    if (isHeading(line) && current.some((l) => l.trim())) {
      out.push(current.join("\n"));
      current = [line];
      continue;
    }
    current.push(line);
  }

  if (current.some((l) => l.trim())) out.push(current.join("\n"));
  return out.length ? out : [block];
};

const cleanHeading = (line: string) =>
  line.trim().replace(/^#{1,6}\s+/, "").replace(/\s+$/, "");

/**
 * Lines that are part of a table.
 *
 * Extracted PDF tables arrive as rows of columns separated by runs of spaces,
 * or as markdown pipes. Either way they must not be split across passages: half
 * a table answers nothing, and the half with the numbers usually loses the
 * header row that says what they are.
 */
const isTableRow = (line: string): boolean => {
  const t = line.trim();
  if (!t) return false;
  if ((t.match(/\|/g)?.length ?? 0) >= 2) return true;
  return t.length < 200 && (t.match(/\s{2,}/g)?.length ?? 0) >= 2;
};

/** BM25's usual constants. k1 damps term frequency, b scales length. */
const K1 = 1.5;
const B = 0.75;

/**
 * Words too common to discriminate. Kept short on purpose - an aggressive list
 * removes terms that matter in a technical document ("no", "not", "between").
 */
const STOP = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has",
  "have", "in", "is", "it", "its", "of", "on", "or", "that", "the", "this",
  "to", "was", "were", "will", "with", "what", "which", "who", "whom", "how",
  "does", "do", "did", "can", "could", "would", "should", "about", "me",
  "my", "i", "you", "your", "please", "tell", "give",
]);

export const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((t) => t.length > 1 && !STOP.has(t));

/**
 * Split on blank lines first, so a passage is a paragraph or a few, and only
 * fall back to cutting mid-paragraph when one is longer than a chunk by itself.
 * Overlap carries a sentence across the seam, so an answer that straddles two
 * chunks still appears whole in one of them.
 */
/**
 * Split a document into retrievable passages.
 *
 * Three things beyond cutting at a length, all of which change what an answer
 * can say:
 *
 *  - Headings are tracked, so each passage knows the section it belongs to.
 *  - A run of table rows is kept whole, because half a table is useless.
 *  - A page break starts a new passage where one is due, so a citation can
 *    name a page.
 *
 * `pages` is the per-page text when the source had pages; pass nothing and the
 * whole document is treated as one.
 */
export function chunkText(text: string, pages?: string[]): DocumentChunk[] {
  const source = pages?.length ? pages : [text];
  const chunks: DocumentChunk[] = [];

  let heading: string | undefined;
  let buffer = "";
  let bufferPage = 1;
  /*
   * The heading the BUFFER belongs to, which is not the heading currently in
   * scope: text accumulates, and by the time it is flushed the reader has
   * usually moved into the next section. Labelling with `heading` put page
   * one's fees under page two's "Service Levels".
   */
  let bufferHeading: string | undefined;

  const push = (body: string, page: number, section?: string) => {
    const trimmed = body.trim();
    if (trimmed) {
      chunks.push({ i: chunks.length, text: trimmed, heading: section, page });
    }
  };

  const flush = (page: number) => {
    const trimmed = buffer.trim();
    push(trimmed, bufferPage, bufferHeading);
    // Carry a tail across the seam, so an answer straddling two passages still
    // appears whole in one of them.
    buffer = trimmed.length > CHUNK_OVERLAP ? trimmed.slice(-CHUNK_OVERLAP) : "";
    bufferPage = page;
  };

  /*
   * A section boundary always ends a passage, however little has accumulated.
   * Waiting until the buffer was half full merged the end of one section into
   * the start of the next, and the merged passage took the wrong heading.
   */
  const startSection = (next: string, page: number) => {
    if (buffer.trim()) {
      push(buffer, bufferPage, bufferHeading);
      buffer = "";
    }
    heading = next;
    bufferHeading = next;
    bufferPage = page;
  };

  for (let p = 0; p < source.length; p++) {
    const pageNumber = p + 1;
    const blocks = source[p]
      .split(/\n\s*\n/)
      .map((b) => b.replace(/[ \t]+$/gm, "").trim())
      .filter(Boolean)
      // Recovers structure from text that arrived without blank lines.
      .flatMap(splitOnHeadings)
      .map((b) => b.trim())
      .filter(Boolean);

    for (const block of blocks) {
      const lines = block.split("\n");

      // A block that is only a heading sets the section and carries no text.
      if (lines.length === 1 && isHeading(lines[0])) {
        startSection(cleanHeading(lines[0]), pageNumber);
        continue;
      }

      // A heading on the first line, with its section following.
      if (lines.length > 1 && isHeading(lines[0])) {
        startSection(cleanHeading(lines[0]), pageNumber);
        lines.shift();
      }

      const body = lines.join("\n").trim();
      if (!body) continue;

      const tabular = lines.filter(isTableRow).length >= 2;

      // A table goes in whole, even past the usual size, and on its own.
      if (tabular) {
        if (buffer.trim()) push(buffer, bufferPage, bufferHeading);
        buffer = "";
        push(body, pageNumber, heading);
        bufferPage = pageNumber;
        bufferHeading = heading;
        continue;
      }

      if (body.length > CHUNK_CHARS) {
        if (buffer.trim()) push(buffer, bufferPage, bufferHeading);
        buffer = "";
        for (let at = 0; at < body.length; at += CHUNK_CHARS - CHUNK_OVERLAP) {
          push(body.slice(at, at + CHUNK_CHARS), pageNumber, heading);
        }
        bufferPage = pageNumber;
        bufferHeading = heading;
        continue;
      }

      if (buffer.length + body.length + 2 > CHUNK_CHARS) flush(pageNumber);
      if (!buffer) {
        bufferPage = pageNumber;
        bufferHeading = heading;
      }
      buffer = buffer ? `${buffer}\n\n${body}` : body;
    }
  }

  push(buffer, bufferPage, bufferHeading);
  return chunks;
}

export interface RetrievedPassage extends DocumentChunk {
  documentName: string;
  score: number;
}

interface IndexedChunk extends DocumentChunk {
  documentName: string;
  terms: string[];
  length: number;
}

/**
 * Rank passages against a question with BM25.
 *
 * Scored across every uploaded document at once, so a question can be answered
 * from whichever one holds the answer without the asker naming it.
 */
export function retrieve(
  documents: { name: string; chunks: DocumentChunk[] }[],
  question: string,
  limit = 5,
): RetrievedPassage[] {
  const queryTerms = tokenize(question);
  if (!queryTerms.length) return [];

  const indexed: IndexedChunk[] = [];
  for (const doc of documents) {
    for (const chunk of doc.chunks) {
      /*
       * The heading counts, and counts twice.
       *
       * A section called "Fees and Payment" is about fees whether or not its
       * sentences repeat the word, and the document name carries the subject
       * too - "acme-msa.pdf" answers "what does the Acme agreement say". Two
       * copies is a blunt weighting, but it is the difference between finding
       * the right section and finding whichever paragraph happened to repeat
       * a term.
       */
      const headingTerms = chunk.heading ? tokenize(chunk.heading) : [];
      const terms = [
        ...tokenize(chunk.text),
        ...headingTerms,
        ...headingTerms,
      ];
      indexed.push({
        ...chunk,
        documentName: doc.name,
        terms,
        length: terms.length,
      });
    }
  }
  if (!indexed.length) return [];

  const averageLength =
    indexed.reduce((total, c) => total + c.length, 0) / indexed.length || 1;

  // How many passages contain each query term, for the inverse document
  // frequency: a term in every passage tells you nothing about which to pick.
  const containing = new Map<string, number>();
  for (const term of new Set(queryTerms)) {
    let n = 0;
    for (const chunk of indexed) if (chunk.terms.includes(term)) n++;
    containing.set(term, n);
  }

  const total = indexed.length;
  const scored = indexed.map((chunk) => {
    const counts = new Map<string, number>();
    for (const term of chunk.terms) {
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }

    let score = 0;
    for (const term of queryTerms) {
      const frequency = counts.get(term);
      if (!frequency) continue;
      const n = containing.get(term) ?? 0;
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
      const normalised =
        frequency * (K1 + 1) /
        (frequency + K1 * (1 - B + (B * chunk.length) / averageLength));
      score += idf * normalised;
    }

    return {
      i: chunk.i,
      text: chunk.text,
      heading: chunk.heading,
      page: chunk.page,
      documentName: chunk.documentName,
      score,
    };
  });

  return scored
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .sort((a, b) => a.i - b.i);
}

/**
 * Words that ask *about* a document rather than about anything in it.
 *
 * Includes the Hindi/Hinglish a lot of people actually type - "iss document me
 * kya hai" is the same question as "what's in this document" and deserves the
 * same answer.
 */
const META_TERMS = new Set([
  "document", "documents", "doc", "docs", "pdf", "file", "paper", "text",
  "summary", "summarise", "summarize", "summarised", "summarized", "summarising",
  "overview", "gist", "tldr", "abstract", "contents", "content",
  "say", "says", "said", "explain", "describe", "contain", "contains",
  "inside", "isme", "ismein", "iske", "iss", "kya", "hai", "likha", "bare",
  "yeh", "ye", "uploaded", "attached", "briefly", "short", "shortly",
  // Words that ask for a summary without naming a subject. "Brief me on the
  // topics" is the same request as "summarise this", and the misspelling is
  // included because it is the one people actually type.
  "brief", "breif", "topics", "topic", "points", "main", "key", "cover",
  "covers", "covered", "covering", "all", "whole", "entire", "general",
  "structure", "outline", "sections", "chapters", "highlights",
]);

/**
 * A question with nothing specific to look for.
 *
 * "Summarise this document" and "iss document me kya hai" have no terms BM25
 * can rank on - strip the words that only name the document itself and nothing
 * is left - so they get the opening passages, which is where a document says
 * what it is. "What does the document say about fees" keeps "fees", so it goes
 * through retrieval like any other question.
 *
 * Tested by residue rather than by phrase: a list of overview phrasings never
 * covers how people actually type, and the first attempt classified "what is
 * the annual subscription fee" as a summary request because it began with
 * "what is the".
 */
export const isOverviewQuestion = (question: string): boolean =>
  tokenize(question).every((term) => META_TERMS.has(term));

/**
 * Split a message into the questions it actually contains.
 *
 * People ask three things in one go, and ranking the whole blob at once buries
 * the rare terms: "what is EDA, why does it matter, and what are the steps"
 * scores as one bag of words, so the passage answering the third question
 * often loses to one that happens to repeat the first. Each question gets its
 * own retrieval and the results are merged.
 */
export function splitQuestions(message: string): string[] {
  const parts = message
    // After a question mark, or a numbered or bulleted item on its own line.
    .split(/(?<=\?)\s+|\n\s*(?:\d+[.)]|[-*•])\s*|\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 2);

  return parts.length > 1 ? parts : [message.trim()];
}

/**
 * Passages spread across a document rather than taken from the front.
 *
 * What a summary needs: an opening tells you the title, the middle tells you
 * what it actually covers. Also the safety net when retrieval finds nothing -
 * see selectPassages.
 */
export function spreadPassages(
  documents: { name: string; chunks: DocumentChunk[] }[],
  limit = 6,
): RetrievedPassage[] {
  const out: RetrievedPassage[] = [];
  const each = Math.max(1, Math.floor(limit / Math.max(1, documents.length)));

  for (const doc of documents) {
    const { chunks } = doc;
    if (!chunks.length) continue;

    // The first passage always, then evenly through the rest.
    const picked = new Set<number>([0]);
    const step = Math.max(1, Math.floor(chunks.length / each));
    for (let i = step; i < chunks.length && picked.size < each; i += step) {
      picked.add(i);
    }
    for (const i of [...picked].sort((a, b) => a - b)) {
      out.push({ ...chunks[i], documentName: doc.name, score: 0 });
    }
  }
  return out;
}

/** Roughly 3k tokens of document per answer - generous, and bounded. */
const CONTEXT_CHARS = 12_000;

/**
 * Everything the model should see about the documents for one message.
 *
 * The rule that matters: an attached document is never left unused. If
 * retrieval finds nothing - a typo, a paraphrase, or vocabulary the document
 * simply does not share, like asking about "topics" of a slide deck that never
 * uses the word - it falls back to a spread of the document rather than
 * reporting a blank. Reporting a blank is what made Pixe answer "you haven't
 * shared any document" about a document sitting right there.
 */
export function selectPassages(
  documents: { name: string; chunks: DocumentChunk[] }[],
  message: string,
  budget = CONTEXT_CHARS,
): RetrievedPassage[] {
  if (!documents.length) return [];

  const questions = splitQuestions(message);
  const wantsOverview = questions.some(isOverviewQuestion);

  // Merged across sub-questions, keeping the best score for each passage.
  const best = new Map<string, RetrievedPassage>();
  for (const question of questions) {
    if (isOverviewQuestion(question)) continue;
    for (const hit of retrieve(documents, question, 6)) {
      const key = `${hit.documentName}#${hit.i}`;
      const seen = best.get(key);
      if (!seen || hit.score > seen.score) best.set(key, hit);
    }
  }

  const chosen = [...best.values()].sort((a, b) => b.score - a.score);

  /*
   * Pull in the passage either side of the best hits.
   *
   * Chunk boundaries are arbitrary and answers straddle them: the sentence
   * naming a figure is often in one passage and the figure in the next. This
   * is the cheap version of what a graph-based RAG gets from its "belongs_to"
   * edges - keeping retrieved material contiguous rather than as isolated
   * fragments.
   */
  const byName = new Map(documents.map((d) => [d.name, d.chunks]));
  for (const hit of chosen.slice(0, 3)) {
    const siblings = byName.get(hit.documentName);
    if (!siblings) continue;
    for (const offset of [-1, 1]) {
      const neighbour = siblings.find((c) => c.i === hit.i + offset);
      if (!neighbour) continue;
      const key = `${hit.documentName}#${neighbour.i}`;
      if (best.has(key)) continue;
      const passage = {
        ...neighbour,
        documentName: hit.documentName,
        score: hit.score * 0.3,
      };
      best.set(key, passage);
      chosen.push(passage);
    }
  }

  if (wantsOverview || !chosen.length) {
    for (const passage of spreadPassages(documents)) {
      const key = `${passage.documentName}#${passage.i}`;
      if (!best.has(key)) chosen.push(passage);
    }
  }

  // Trim to the budget, then put what survives back into reading order so the
  // model sees the document's own sequence rather than a ranking.
  const kept: RetrievedPassage[] = [];
  let used = 0;
  for (const passage of chosen) {
    if (used + passage.text.length > budget && kept.length) break;
    kept.push(passage);
    used += passage.text.length;
  }

  return kept.sort((a, b) =>
    a.documentName === b.documentName
      ? a.i - b.i
      : a.documentName.localeCompare(b.documentName),
  );
}

/**
 * How a passage is introduced to the model.
 *
 * Section and page are stated because they are what turns "the fee is 48,000"
 * into "the fee is 48,000, from Fees and Payment on page 2" - and because a
 * model that can see where something came from is less likely to blend two
 * documents together.
 */
export function passageLabel(passage: RetrievedPassage): string {
  const parts = [passage.documentName];
  if (passage.page) parts.push(`page ${passage.page}`);
  if (passage.heading) parts.push(`"${passage.heading}"`);
  return parts.join(", ");
}

export function openingPassages(
  documents: { name: string; chunks: DocumentChunk[] }[],
  limit = 4,
): RetrievedPassage[] {
  const out: RetrievedPassage[] = [];
  for (const doc of documents) {
    for (const chunk of doc.chunks.slice(0, limit)) {
      out.push({ ...chunk, documentName: doc.name, score: 0 });
    }
  }
  return out.slice(0, limit);
}
