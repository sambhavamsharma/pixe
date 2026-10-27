/**
 * Edits made straight on the preview, applied to the generated source with no
 * model involved: a heading's text changed in place, a photo swapped by
 * dropping a new one on it, and - for a change only a model can make - the
 * file a clicked element most likely lives in, so the follow-up names it.
 *
 * The page only knows what the browser rendered. The source has that text
 * somewhere, but wrapped across lines, with entities, or inside a string in a
 * data array; these functions find it anyway, and refuse rather than guess
 * when it is in more than one place.
 */

export const EDITABLE_SOURCE = /^(app|components|lib|hooks|content|data)\/.*\.(tsx|jsx|ts|js|mdx|md|json)$/;
const NEVER = /(^|\/)(generated|node_modules|\.next)(\/|$)|^lib\/utils\.ts$/;

/** The files an edit may touch. */
export function editableFiles(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([p]) => EDITABLE_SOURCE.test(p) && !NEVER.test(p)));
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A pattern for rendered text as it may be written in source: any run of
 * whitespace may be a line break and indentation, and the characters JSX
 * makes people escape may be written as entities or `{"'"}`.
 */
export function textPattern(rendered: string): RegExp | null {
  const text = rendered.replace(/\s+/g, " ").trim();
  if (!text || text.length > 2000) return null;
  const variants: Record<string, string> = {
    "'": `(?:'|&apos;|&#39;|&rsquo;|’|\\{"'"\\})`,
    "’": `(?:’|&rsquo;|'|&apos;|&#39;)`,
    '"': `(?:"|&quot;|&#34;|\\{'"'\\})`,
    "&": `(?:&|&amp;)`,
    "<": `(?:<|&lt;)`,
    ">": `(?:>|&gt;)`,
    "{": `(?:\\{"\\{"\\}|&#123;)`,
    "}": `(?:\\{"\\}"\\}|&#125;)`,
    " ": `(?: |&nbsp;| )`,
  };
  const source = [...text]
    .map((ch) => (ch === " " ? "\\s+" : variants[ch] ?? escapeRegExp(ch)))
    .join("")
    // "a {"'"} b" style splits put JSX expressions between words; allow them to be adjacent.
    .replace(/(\\s\+)+/g, "\\s+");
  return new RegExp(source, "g");
}

export interface TextMatch {
  file: string;
  start: number;
  end: number;
  /** "string" when the text is inside a quoted string in code, "jsx" when it is JSX text. */
  context: "string" | "jsx";
  quote?: string;
  /**
   * The text is the whole of a JSX text run or a whole string - not a word
   * inside a longer sentence. A click edits a whole piece of text, so only
   * these are candidates when there are any.
   */
  whole: boolean;
}

function isWhole(content: string, start: number, end: number, ctx: { context: "string" | "jsx"; quote?: string }): boolean {
  if (ctx.context === "string") return content[start - 1] === ctx.quote && content[end] === ctx.quote;
  const before = content.slice(Math.max(0, start - 200), start).replace(/\s+$/, "");
  const after = content.slice(end, end + 200).replace(/^\s+/, "");
  return /[>}]$/.test(before) && /^[<{]/.test(after);
}

function contextAt(content: string, start: number, end: number): { context: "string" | "jsx"; quote?: string } {
  const before = content[start - 1];
  const after = content[end];
  if ((before === '"' || before === "'" || before === "`") && after === before) return { context: "string", quote: before };
  // Text that is only part of a string literal: the nearest quote on the same line, unclosed before the match.
  const lineStart = content.lastIndexOf("\n", start - 1) + 1;
  const head = content.slice(lineStart, start);
  for (const q of ['"', "'", "`"]) {
    const count = head.split(q).length - 1;
    const closes = content.indexOf(q, end);
    const eol = content.indexOf("\n", end);
    if (count % 2 === 1 && closes !== -1 && (eol === -1 || closes < eol) && !/[<>]/.test(head.slice(head.lastIndexOf(q)))) {
      return { context: "string", quote: q };
    }
  }
  return { context: "jsx" };
}

/** Every place the rendered text appears in the given files. */
export function findText(files: Record<string, string>, rendered: string): TextMatch[] {
  const pattern = textPattern(rendered);
  if (!pattern) return [];
  const out: TextMatch[] = [];
  for (const [file, content] of Object.entries(files)) {
    for (const m of content.matchAll(pattern)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const ctx = contextAt(content, start, end);
      out.push({ file, start, end, ...ctx, whole: isWhole(content, start, end, ctx) });
    }
  }
  return out;
}

/** The page file a route is served from, in the conventional places. */
export function pageFileFor(route: string, files: Record<string, string>): string | null {
  const clean = route.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const segment = clean === "/" ? "" : clean.slice(1);
  const candidates = Object.keys(files).filter((p) => {
    if (!/\/page\.(tsx|jsx|mdx)$/.test(p)) return false;
    // Route groups "(marketing)" do not appear in the URL.
    const dir = p.replace(/^app\//, "").replace(/\/?page\.(tsx|jsx|mdx)$/, "").split("/").filter((s) => !/^\(.*\)$/.test(s)).join("/");
    return dir === segment;
  });
  return candidates[0] ?? null;
}

/** The class list written on the element a match sits in: the nearest className before it. */
function classesBefore(content: string, start: number): Set<string> | null {
  const head = content.slice(Math.max(0, start - 600), start);
  // The opening tag the text belongs to is the last one before it.
  const tagStart = head.lastIndexOf("<");
  if (tagStart === -1) return null;
  const m = /className=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\}|\{cn\(\s*"([^"]*)")/.exec(head.slice(tagStart));
  const raw = m ? m[1] ?? m[2] ?? m[3] ?? m[4] ?? "" : "";
  const tokens = raw.split(/\s+/).filter((c) => c && !c.includes("${"));
  return tokens.length ? new Set(tokens) : null;
}

/**
 * Which matches to edit. Only whole pieces of text count when there are any,
 * so "Research" in a nav link is not confused with the word inside a
 * sentence. Of those: the only one, or - when the same text is in several
 * places - the ones whose class list is the clicked element's. A nav link and
 * a button can both say "Research"; their classes tell them apart. The same
 * link drawn twice in one file (a desktop and a mobile menu) cannot be told
 * apart and is meant to say the same thing, so both are edited. Anything else
 * is refused with the places found rather than guessed: a guess once
 * rewrote a home-page button when the header link was the one clicked.
 */
export function pickMatch(
  found: TextMatch[],
  files: Record<string, string>,
  clicked?: { className?: string | null; landmarks?: string[] | null },
): { matches: TextMatch[] } | { error: string } {
  if (!found.length) {
    return { error: "That text was not found in the site's source - it may be built by code from data. Ask for the change in the chat instead." };
  }
  const wholes = found.filter((m) => m.whole);
  const matches = wholes.length ? wholes : found;
  if (matches.length === 1) return { matches };

  const domClasses = new Set((clicked?.className ?? "").split(/\s+/).filter(Boolean));
  if (domClasses.size) {
    // How much of each match's written class list the clicked element has.
    const scored = matches.map((m) => {
      const written = classesBefore(files[m.file], m.start);
      return { m, score: written ? [...written].filter((c) => domClasses.has(c)).length / written.size : 0 };
    });
    const best = Math.max(...scored.map((x) => x.score));
    const top = scored.filter((x) => best - x.score < 0.01).map((x) => x.m);
    const rest = scored.filter((x) => best - x.score >= 0.01);
    const clearlyBest = best >= 0.6 && rest.every((x) => best - x.score >= 0.2);
    if (clearlyBest) {
      if (new Set(top.map((m) => m.file)).size === 1) return { matches: top };
      const inRegion = byLandmarks(top, files, clicked?.landmarks ?? []);
      if (inRegion) return { matches: inRegion };
    }
  }

  const places = [...new Set(matches.map((m) => m.file))];
  return {
    error: `That text appears in ${matches.length} places (${places.slice(0, 4).join(", ")}${places.length > 4 ? ", …" : ""}) and it is not clear which one you clicked, so it was not changed. Ask for the change in the chat instead.`,
  };
}

/**
 * Among places that look the same, the ones in the file that draws the page
 * region the click was in: a header link's file has the <header> and <nav>, a
 * footer link's has the <footer>. Only an answer that lands in one file counts.
 */
function byLandmarks(candidates: TextMatch[], files: Record<string, string>, landmarks: string[]): TextMatch[] | null {
  if (!landmarks.length) return null;
  const hits = (file: string) => landmarks.filter((l) => new RegExp(`<${l}[\\s>]`).test(files[file] ?? "")).length;
  const scored = candidates.map((m) => ({ m, hits: hits(m.file) }));
  const most = Math.max(...scored.map((x) => x.hits));
  if (most === 0) return null;
  const chosen = scored.filter((x) => x.hits === most).map((x) => x.m);
  return new Set(chosen.map((m) => m.file)).size === 1 ? chosen : null;
}

/** Several edits to one file, applied from the end so earlier offsets stay right. */
export function applyMatches(content: string, matches: TextMatch[], replacement: (m: TextMatch) => string): string {
  return [...matches].sort((a, b) => b.start - a.start).reduce((text, m) => applyMatch(text, m, replacement(m)), content);
}

/** New text, written so it means the same thing where it lands. */
export function encodeReplacement(text: string, match: Pick<TextMatch, "context" | "quote">): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (match.context === "string") {
    const q = match.quote ?? '"';
    let out = flat.replace(/\\/g, "\\\\").split(q).join(`\\${q}`);
    if (q === "`") out = out.replace(/\$\{/g, "\\${");
    return out;
  }
  return flat
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
}

export function applyMatch(content: string, match: TextMatch, replacement: string): string {
  return content.slice(0, match.start) + replacement + content.slice(match.end);
}

/**
 * What to look for in the source for an image the browser loaded: next/image
 * serves "/_next/image?url=%2Fassets%2Fx.webp&w=1080", a local file is
 * "http://localhost:3104/assets/x.webp", and a remote photo is its full URL.
 */
export function imageSourceCandidates(src: string, previewOrigin?: string): string[] {
  let url: URL;
  try {
    url = new URL(src, previewOrigin ?? "http://localhost");
  } catch {
    return [src];
  }
  if (url.pathname === "/_next/image") {
    const inner = url.searchParams.get("url");
    if (inner) return imageSourceCandidates(inner, previewOrigin);
  }
  const local = !previewOrigin || url.origin === new URL(previewOrigin).origin || /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
  if (local) {
    const path = decodeURIComponent(url.pathname);
    return [path, path.replace(/^\//, "")];
  }
  const withoutQuery = `${url.origin}${url.pathname}`;
  return [...new Set([url.toString(), src, withoutQuery])];
}

/** Every file that refers to the image, with how many times. */
export function findImageReferences(files: Record<string, string>, candidates: string[]): { file: string; needle: string; count: number }[] {
  const out: { file: string; needle: string; count: number }[] = [];
  for (const [file, content] of Object.entries(files)) {
    for (const needle of candidates) {
      if (!needle || needle.length < 4) continue;
      // Only as a whole quoted value, so "/a.webp" never matches inside "/data.webp".
      const quoted = new RegExp(`(["'\`(])${escapeRegExp(needle)}(["'\`)])`, "g");
      const count = [...content.matchAll(quoted)].length;
      if (count) {
        out.push({ file, needle, count });
        break;
      }
    }
  }
  return out;
}

export function replaceImageReference(content: string, needle: string, next: string): string {
  return content.replace(new RegExp(`(["'\`(])${escapeRegExp(needle)}(["'\`)])`, "g"), (_m, a: string, b: string) => `${a}${next}${b}`);
}

/**
 * For a change only a model can make: the files the clicked element most
 * likely comes from, best first - where its own text is, then where its
 * class list is, then the page being looked at.
 */
export function locateElement(
  files: Record<string, string>,
  element: { text?: string | null; className?: string | null; id?: string | null },
  route: string,
): string[] {
  const score = new Map<string, number>();
  const add = (file: string, n: number) => score.set(file, (score.get(file) ?? 0) + n);
  const text = (element.text ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (text.length >= 3) for (const m of findText(files, text)) add(m.file, 10);
  if (element.id) for (const [f, c] of Object.entries(files)) if (c.includes(`id="${element.id}"`)) add(f, 8);
  const classes = (element.className ?? "").split(/\s+/).filter((c) => c.length > 2).slice(0, 12);
  if (classes.length >= 2) {
    for (const [f, c] of Object.entries(files)) {
      const hits = classes.filter((cls) => c.includes(cls)).length;
      if (hits >= Math.ceil(classes.length * 0.7)) add(f, 3 + hits / classes.length);
    }
  }
  const page = pageFileFor(route, files);
  if (page) add(page, 1);
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f).slice(0, 3);
}
