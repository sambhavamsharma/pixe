import { tokenize } from "./documents";

/**
 * Checks each cited sentence of a written answer against the source it cites.
 *
 * Research and document writing ask the writer to end every factual sentence
 * with a marker - [S3] for a web source, [D2] for a passage of an upload. A
 * model will happily put a marker on a sentence the source never says; this
 * catches that, in code, without another model call:
 *
 *   - a sentence's content words must mostly appear in what it cites
 *     (SUPPORT_THRESHOLD of them, after dropping stop words);
 *   - every number in the sentence must appear in the cited text - a changed
 *     figure is the most common and most damaging way to misquote a source.
 *
 * Lexical, so it can be fooled by a paraphrase that keeps the words and flips
 * the meaning, and it can flag a faithful paraphrase that uses other words.
 * It is a floor, not a judge: an unsupported sentence goes back to the writer
 * once (FACT_REVISER_PROMPT) and is marked "unverified" if it survives.
 */

export const SUPPORT_THRESHOLD = 0.6;

export interface ClaimSource {
  id: string;
  text: string;
}

export interface CheckedSentence {
  sentence: string;
  markers: string[];
  score: number;
  missingNumbers: string[];
  supported: boolean;
}

export interface ClaimReport {
  cited: number;
  supported: number;
  uncited: number;
  sentences: CheckedSentence[];
  unsupported: CheckedSentence[];
  /** Markers that name no source. */
  unknownMarkers: string[];
}

const MARKER = /\[([SD]\d+)\]/g;

/** Sentences, keeping their markers; headings and list bullets count as lines. */
export function splitSentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?](?:\s*\[[SD]\d+\])*)\s+(?=[A-Z0-9"“(])/))
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^#{1,6}\s/.test(s));
}

const numbersIn = (s: string): string[] =>
  [...s.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, "")).filter((n) => n.length > 1 || Number(n) > 9);

export function checkClaims(text: string, sources: readonly ClaimSource[]): ClaimReport {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const tokensOf = new Map(sources.map((s) => [s.id, new Set(tokenize(s.text))]));
  const sourceNumbers = new Map(sources.map((s) => [s.id, s.text.replace(/,/g, "")]));
  const sentences: CheckedSentence[] = [];
  const unknownMarkers = new Set<string>();
  let uncited = 0;

  for (const sentence of splitSentences(text)) {
    const markers = [...new Set([...sentence.matchAll(MARKER)].map((m) => m[1]))];
    const body = sentence.replace(MARKER, " ").replace(/^[-*]\s+/, "");
    if (!markers.length) {
      if (tokenize(body).length >= 4) uncited += 1;
      continue;
    }
    for (const m of markers) if (!byId.has(m)) unknownMarkers.add(m);
    const known = markers.filter((m) => byId.has(m));
    const words = [...new Set(tokenize(body))];
    const vocab = new Set(known.flatMap((m) => [...(tokensOf.get(m) ?? [])]));
    const score = words.length ? words.filter((w) => vocab.has(w)).length / words.length : 1;
    const cited = known.map((m) => sourceNumbers.get(m) ?? "").join(" ");
    const missingNumbers = numbersIn(body).filter((n) => !new RegExp(`(?<![\\d.])${n.replace(".", "\\.")}(?![\\d])`).test(cited));
    sentences.push({
      sentence,
      markers,
      score: Math.round(score * 100) / 100,
      missingNumbers,
      supported: known.length > 0 && score >= SUPPORT_THRESHOLD && missingNumbers.length === 0,
    });
  }
  const unsupported = sentences.filter((s) => !s.supported);
  return {
    cited: sentences.length,
    supported: sentences.length - unsupported.length,
    uncited,
    sentences,
    unsupported,
    unknownMarkers: [...unknownMarkers],
  };
}

/** The unsupported sentences, as the reviser is told about them. */
export function describeUnsupported(report: ClaimReport): string {
  return report.unsupported
    .map((s) => {
      const why = [
        s.score < SUPPORT_THRESHOLD ? `only ${Math.round(s.score * 100)}% of its words appear in ${s.markers.join("")}` : "",
        s.missingNumbers.length ? `${s.missingNumbers.join(", ")} not in ${s.markers.join("")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      return `- "${s.sentence}" (${why || "cites a source that does not exist"})`;
    })
    .join("\n");
}

/** Marks sentences that are still unsupported after revision. */
export function markUnverified(text: string, report: ClaimReport): string {
  let out = text;
  for (const s of report.unsupported) out = out.replace(s.sentence, `${s.sentence} *(unverified)*`);
  return out;
}
