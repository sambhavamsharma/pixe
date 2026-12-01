/**
 * How a run's question to the user is stored and read back.
 *
 * A QUESTION message's content is what the user reads and what later turns
 * see in the conversation, so it stays plain text: the question, then the
 * suggested answers as a numbered list under "Options:". The project page turns
 * the options into buttons (message-card.tsx); typing any other answer works
 * just as well. Pure, so the client can import it.
 */

export interface ParsedQuestion {
  question: string;
  options: string[];
}

const OPTIONS_HEADING = "\n\nOptions:\n";

export function formatQuestion(question: string, options: readonly string[] | null | undefined): string {
  const clean = (options ?? []).map((o) => o.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 4);
  const q = question.trim();
  return clean.length ? `${q}${OPTIONS_HEADING}${clean.map((o, i) => `${i + 1}. ${o}`).join("\n")}` : q;
}

export function parseQuestion(content: string): ParsedQuestion {
  const at = content.lastIndexOf(OPTIONS_HEADING);
  if (at === -1) return { question: content, options: [] };
  const options = content
    .slice(at + OPTIONS_HEADING.length)
    .split("\n")
    .map((l) => /^\d+\.\s+(.+)$/.exec(l.trim())?.[1])
    .filter((o): o is string => Boolean(o));
  return { question: content.slice(0, at), options };
}
