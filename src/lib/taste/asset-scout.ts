import sharp from "sharp";

import { assertPublicUrl } from "@/lib/net-guard";

/**
 * Unsplash search + download + optimize - no sandbox coupling here (that's
 * src/agent/asset-scout.ts). Every function is independently testable and
 * every failure is caught by the caller (src/agent/asset-scout.ts), never
 * here - one bad image must never abort the ones after it.
 */

export interface UnsplashHit {
  url: string;
  width: number;
  height: number;
  alt: string | null;
  photographer: string;
  photographerUrl: string;
  downloadTrackUrl: string;
}

const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;

interface UnsplashPhoto {
  urls: { regular: string };
  width: number;
  height: number;
  alt_description: string | null;
  user: { name: string; links: { html: string } };
  links: { download_location: string };
}

/** Searches Unsplash and returns the best hit, or null on any failure. */
export async function searchUnsplash(query: string, apiKey: string): Promise<UnsplashHit | null> {
  try {
    const url = new URL("https://api.unsplash.com/search/photos");
    url.searchParams.set("query", query);
    url.searchParams.set("per_page", "3");
    url.searchParams.set("orientation", "landscape");

    const res = await fetch(url, {
      headers: { Authorization: `Client-ID ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;

    const data = (await res.json()) as { results?: UnsplashPhoto[] };
    const photo = data.results?.[0];
    if (!photo) return null;

    // Same SSRF guard the page-fetch connector uses - a search API result is
    // still an external URL the server is about to fetch.
    const validated = await assertPublicUrl(photo.urls.regular);

    return {
      url: validated.toString(),
      width: photo.width,
      height: photo.height,
      alt: photo.alt_description,
      photographer: photo.user.name,
      photographerUrl: photo.user.links.html,
      downloadTrackUrl: photo.links.download_location,
    };
  } catch {
    return null;
  }
}

/** Sent with every request: Wikimedia refuses anonymous-looking clients, and it is polite anyway. */
const USER_AGENT = "Pixe/0.1 (website builder; image search for generated sites)";

export interface OpenverseHit {
  id: string;
  url: string;
  width: number;
  height: number;
  title: string;
  creator: string | null;
  creatorUrl: string | null;
  landingUrl: string | null;
  license: string;
  /** Ready-made credit line from Openverse. Required for CC BY / BY-SA. */
  attribution: string;
}

interface OpenverseResult {
  id: string;
  title?: string | null;
  url: string;
  width?: number | null;
  height?: number | null;
  filetype?: string | null;
  filesize?: number | null;
  creator?: string | null;
  creator_url?: string | null;
  foreign_landing_url?: string | null;
  license: string;
  license_version?: string | null;
  attribution?: string | null;
  tags?: { name: string }[] | null;
}

const OPENVERSE_URL = "https://api.openverse.org/v1/images/";
const DOWNLOADABLE = new Set(["jpg", "jpeg", "png", "webp"]);

const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from has have in into is it its of on or " +
    "our so that the their them they this to was we with you your should would " +
    "could can will must not no very just also like feel feels known make build " +
    "create want need please use using made based " +
    // What a prompt says about the site rather than the picture.
    "site website page pages one-page landing template startup generic section " +
    "sections app brand business company studio small big new modern clean " +
    "premium quiet confident beautiful simple minimal elegant luxury bold " +
    "stylish professional creative unique real best high quality one boutique " +
    // What an asset-plan description says about the photo rather than its subject.
    "image images photo photos photography picture pictures shot shots hero " +
    "main supporting background banner cover story section header wide close " +
    "closeup view showing shows"
  ).split(/\s+/),
);

/**
 * The words in a piece of text that name something a photo could show.
 *
 * Search APIs match titles and tags, so "the main hero image" or a creative
 * brief's "quiet, confident, premium" finds nothing useful - or worse, a
 * random picture that happens to share one word. Proper nouns go too: the
 * business's own name ("Marchetti & Voss") matches nothing but strangers.
 */
export function subjectKeywords(text: string, max = 4): string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/[A-Za-z][A-Za-z-]*/g)) {
    const token = match[0];
    const before = text.slice(0, match.index).trimEnd();
    const sentenceStart = before === "" || /[.!?:\n]$/.test(before);
    if (!sentenceStart && /^[A-Z]/.test(token)) continue; // a name, not a subject
    for (const part of token.toLowerCase().split("-")) {
      if (part.length < 3 || STOPWORDS.has(part) || words.includes(part)) continue;
      words.push(part);
    }
  }
  return words.slice(0, max);
}

const openverseSearch = async (
  query: string,
  extra: Record<string, string>,
): Promise<OpenverseResult[]> => {
  const url = new URL(OPENVERSE_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("page_size", "12");
  // Cleared for commercial use, since the generated site may well be one.
  url.searchParams.set("license_type", "commercial");
  url.searchParams.set("size", "large");
  url.searchParams.set("mature", "false");
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);

  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: OpenverseResult[] };
  return data.results ?? [];
};

const usable = (r: OpenverseResult, exclude: Set<string>) =>
  !exclude.has(r.id) &&
  (r.width ?? 0) >= 1000 &&
  (r.filesize == null || r.filesize <= MAX_DOWNLOAD_BYTES) &&
  // Wikimedia often leaves filetype empty; judge by the URL then.
  DOWNLOADABLE.has((r.filetype ?? r.url.split("?")[0].split(".").pop() ?? "").toLowerCase());

/**
 * Searches Openverse - openly licensed images, no API key - for a photo of
 * `keywords`, or null when nothing relevant turns up.
 *
 * Curated stock-style photography (category=photograph) is tagged, so a result
 * there must share a word with the query in its title or tags - Openverse's
 * own ranking will happily return an 1900 portrait for "glass house". It is
 * thin for some subjects, so the general index (mostly Wikimedia, untagged)
 * follows, where Openverse's ranking is all there is. Each keyword set is then
 * retried shorter, since four precise words often match nothing that three do.
 */
export async function searchOpenverse(
  keywords: string[],
  exclude: Set<string> = new Set(),
): Promise<OpenverseHit | null> {
  const attempts = [keywords, keywords.slice(0, 3), keywords.slice(0, 2)]
    .filter((k, i, all) => k.length > 0 && all.findIndex((o) => o.join(" ") === k.join(" ")) === i);

  for (const words of attempts) {
    const query = words.join(" ");
    try {
      const curated = (await openverseSearch(query, { category: "photograph" })).find((r) => {
        if (!usable(r, exclude)) return false;
        const haystack = [r.title ?? "", ...(r.tags ?? []).map((t) => t.name)].join(" ").toLowerCase();
        return words.some((w) => haystack.includes(w));
      });
      const hit = curated ?? (await openverseSearch(query, {})).find((r) => usable(r, exclude));
      if (!hit) continue;

      const validated = await assertPublicUrl(hit.url);
      return {
        id: hit.id,
        url: validated.toString(),
        width: hit.width ?? 0,
        height: hit.height ?? 0,
        title: hit.title ?? query,
        creator: hit.creator ?? null,
        creatorUrl: hit.creator_url ?? null,
        landingUrl: hit.foreign_landing_url ?? null,
        license: [hit.license, hit.license_version].filter(Boolean).join(" "),
        attribution: hit.attribution ?? "",
      };
    } catch {
      // Rate limited or unreachable - try the next, shorter query, then give up.
    }
  }
  return null;
}

/**
 * Unsplash's API terms require pinging this once a photo is actually used
 * (not just searched for) - best-effort, never blocks the build on it.
 */
export async function trackUnsplashDownload(downloadTrackUrl: string, apiKey: string): Promise<void> {
  try {
    await fetch(downloadTrackUrl, {
      headers: { Authorization: `Client-ID ${apiKey}` },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Best-effort - a failed tracking ping must never fail the build.
  }
}

export interface OptimizedImage {
  buffer: Buffer;
  width: number;
  height: number;
}

/** Downloads an image (byte-capped) and re-encodes it to WebP at a target width. */
export async function downloadAndOptimize(url: string, targetWidth: number): Promise<OptimizedImage> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);

  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (contentLength > MAX_DOWNLOAD_BYTES) throw new Error("image exceeds the size cap");

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("image exceeds the size cap");

  const image = sharp(bytes).resize({ width: targetWidth, withoutEnlargement: true });
  const buffer = await image.webp({ quality: 82 }).toBuffer();
  const meta = await sharp(buffer).metadata();

  return { buffer, width: meta.width ?? targetWidth, height: meta.height ?? 0 };
}
