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
}

export interface ExtractedDocument {
  kind: "pdf" | "docx" | "text";
  text: string;
}

/** Roughly a page of prose. Big enough to hold an answer, small enough to aim. */
const CHUNK_CHARS = 1_100;
const CHUNK_OVERLAP = 180;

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
export function chunkText(text: string): DocumentChunk[] {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  const chunks: DocumentChunk[] = [];
  let buffer = "";

  const flush = () => {
    const trimmed = buffer.trim();
    if (trimmed) chunks.push({ i: chunks.length, text: trimmed });
    buffer = trimmed.length > CHUNK_OVERLAP ? trimmed.slice(-CHUNK_OVERLAP) : "";
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > CHUNK_CHARS) {
      flush();
      for (let at = 0; at < paragraph.length; at += CHUNK_CHARS - CHUNK_OVERLAP) {
        chunks.push({
          i: chunks.length,
          text: paragraph.slice(at, at + CHUNK_CHARS).trim(),
        });
      }
      buffer = "";
      continue;
    }

    if (buffer.length + paragraph.length + 2 > CHUNK_CHARS) flush();
    buffer = buffer ? `${buffer}\n\n${paragraph}` : paragraph;
  }

  const tail = buffer.trim();
  if (tail) chunks.push({ i: chunks.length, text: tail });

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
      const terms = tokenize(chunk.text);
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
