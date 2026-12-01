import { assertPublicUrl } from "./net-guard";

/**
 * Fetch a public web page and reduce it to readable text.
 *
 * Shared by the composer's link connector (/api/connectors/fetch) and chat's
 * research reader (src/agent/chat/research.ts), so both get the same guard:
 * public addresses only, every redirect hop re-checked (an open redirect to
 * 169.254.169.254 is the classic way past a check made only on the first
 * URL), a size cap applied while reading, and a timeout.
 */

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 3;

export class WebReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Follows redirects by hand so each hop is checked, not just the first. */
async function fetchPublic(target: URL, signal: AbortSignal, accept: string): Promise<Response> {
  let url = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, {
      signal,
      redirect: "manual",
      headers: {
        // Some sites serve a different page, or nothing, without these.
        "User-Agent": "Mozilla/5.0 (compatible; PixeBot/1.0)",
        Accept: accept,
      },
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      url = await assertPublicUrl(new URL(location, url).toString());
      continue;
    }
    return res;
  }
  throw new WebReadError("Too many redirects.", 400);
}

/** Crude but dependency-free: drop the markup, keep the words. */
export function extractText(html: string): { title: string | null; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? null;
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    // Keep block boundaries so sentences do not run together.
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|br)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t ]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
  return { title, text };
}

/** Raw text of a public URL (an API's JSON, a feed's XML), bounded the same way. */
export async function fetchPublicText(
  raw: string,
  opts: { accept?: string; timeoutMs?: number } = {},
): Promise<{ url: URL; type: string; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? TIMEOUT_MS);
  try {
    const url = await assertPublicUrl(raw.trim());
    const res = await fetchPublic(url, controller.signal, opts.accept ?? "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8");
    if (!res.ok) throw new WebReadError(`That page returned ${res.status}.`, 502);
    // Cap while reading, so a huge page cannot be pulled into memory first.
    const reader = res.body?.getReader();
    if (!reader) throw new WebReadError("That page was empty.", 502);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    return { url, type: res.headers.get("content-type") ?? "", body: Buffer.concat(chunks).toString("utf8") };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw new WebReadError("That page took too long to respond.", 400);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** A public page as readable text. */
export async function readPublicPage(raw: string): Promise<{ url: URL; title: string; text: string }> {
  const { url, type, body } = await fetchPublicText(raw);
  if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) {
    throw new WebReadError(`That link is ${type.split(";")[0] || "not a page"}, not readable text.`, 415);
  }
  const { title, text } = extractText(body);
  if (!text) throw new WebReadError("Nothing readable on that page.", 422);
  return { url, title: title || url.hostname, text };
}
