/**
 * Is this prompt a specification to implement exactly, rather than a brief to
 * interpret?
 *
 * The website pipeline is opinionated on purpose. A one-line request gets a
 * creative director (the Taste Engine), a scaffolded header and footer, a
 * design pass that removes AI tells, and component-library flourishes. Each of
 * those rewrites what the user wrote - the point for "a site for my bakery",
 * and exactly wrong for a spec that already fixes every URL, colour, class
 * name and timing, or for a component pasted in to be integrated as-is. Those
 * are followed literally instead.
 *
 * Decided from the prompt alone, like the rest of the taste pipeline: a long
 * prompt carrying several independent kinds of precision is a spec. One URL or
 * one hex colour in an ordinary request is not.
 */

const MIN_LENGTH = 1500;
const MIN_SIGNALS = 3;

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

const SIGNALS: { name: string; test: (p: string) => boolean }[] = [
  // CSS written out rule by rule: "selector { property: value }".
  { name: "css", test: (p) => count(p, /[\w\-.#:*>\])]\s*\{[^{}]*?:[^{}]*?\}/g) >= 5 },
  // At-rules only appear when someone is writing the stylesheet themselves.
  { name: "at-rules", test: (p) => /@(keyframes|media|font-face)\b/i.test(p) },
  // Markup given as the structure to reproduce.
  {
    name: "markup",
    test: (p) =>
      count(p, /<(div|section|main|header|nav|aside|canvas|video|span|button|img|dl|h[1-6]|ul|ol|li|svg)\b/gi) >= 5,
  },
  // Concrete media to use - often a base URL plus file names rather than full links.
  {
    name: "assets",
    test: (p) =>
      /https?:\/\//i.test(p) && /\.(mp4|webm|mov|m4v|jpe?g|png|gif|webp|avif|svg)\b/i.test(p),
  },
  // The author saying outright that the values are not suggestions.
  {
    name: "exactness",
    test: (p) => /\bexact(ly)?\b|do not substitute|acceptance (checklist|criteria)|copy[- ]paste/i.test(p),
  },
  // Behaviour described as the code that implements it.
  {
    name: "code",
    test: (p) =>
      /\b(getElementById|querySelector|requestAnimationFrame|addEventListener|getBoundingClientRect|getContext|useEffect|useRef)\b/.test(
        p,
      ),
  },
];

/** Which kinds of precision the prompt carries - exported for tests and logs. */
export function specSignals(prompt: string): string[] {
  return SIGNALS.filter((s) => s.test(prompt)).map((s) => s.name);
}

export function isPrescriptiveSpec(prompt: string): boolean {
  if (prompt.length < MIN_LENGTH) return false;
  return specSignals(prompt).length >= MIN_SIGNALS;
}

/**
 * Things a faithful implementation must contain, pulled from the spec: its
 * asset URLs and file names, the element ids its markup declares, and its
 * keyframe names.
 *
 * Only what can be checked mechanically, and only in one direction - missing
 * means missing, while present proves little - so it catches the omissions a
 * model makes when it paraphrases a spec instead of implementing it.
 */
export interface SpecRequirements {
  urls: string[];
  assetFiles: string[];
  ids: string[];
  keyframes: string[];
}

const URL_RE = /https?:\/\/[^\s"'`<>(){}[\]\\,;|]+/g;
const MEDIA_URL_RE = /\.(?:mp4|webm|mov|m4v|jpe?g|png|gif|webp|avif|svg)(?:\?|#|$)/i;
const ASSET_FILE_RE = /[\w-]+\.(?:mp4|webm|mov|m4v|jpe?g|png|gif|webp|avif|svg)\b/gi;
const ID_ATTR_RE = /\bid=["']([A-Za-z][\w-]*)["']/g;
const KEYFRAMES_RE = /@keyframes\s+([A-Za-z][\w-]*)/g;

const unique = (items: string[]) => [...new Set(items)];

export function specRequirements(prompt: string): SpecRequirements {
  // Only links to media. A spec also carries documentation links ("set up via
  // https://ui.shadcn.com/docs"), and demanding those appear in the code would
  // send the agent off pasting URLs into comments to satisfy the check.
  const urls = unique(
    (prompt.match(URL_RE) ?? [])
      .map((u) => u.replace(/[.:]+$/, ""))
      .filter((u) => MEDIA_URL_RE.test(u)),
  );
  const assetFiles = unique(prompt.match(ASSET_FILE_RE) ?? []);
  const ids = unique([...prompt.matchAll(ID_ATTR_RE)].map((m) => m[1]));
  const keyframes = unique([...prompt.matchAll(KEYFRAMES_RE)].map((m) => m[1]));
  return { urls, assetFiles, ids, keyframes };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the written files are missing, as short human-readable lines. */
export function missingFromSpec(req: SpecRequirements, files: Record<string, string>): string[] {
  const all = Object.values(files).join("\n");
  const missing: string[] = [];

  for (const url of req.urls) {
    if (!all.includes(url)) missing.push(`URL ${url}`);
  }
  for (const file of req.assetFiles) {
    if (!all.includes(file)) missing.push(`asset ${file}`);
  }
  for (const id of req.ids) {
    // As an attribute, a lookup, or a CSS selector - any of them shows it is used.
    const used = new RegExp(`["'\`]${escapeRe(id)}["'\`]|#${escapeRe(id)}\\b`).test(all);
    if (!used) missing.push(`element id "${id}"`);
  }
  for (const name of req.keyframes) {
    if (!new RegExp(`@keyframes\\s+${escapeRe(name)}\\b`).test(all)) {
      missing.push(`@keyframes ${name}`);
    }
  }
  return missing;
}
