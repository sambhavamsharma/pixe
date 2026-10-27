import { currentUserId } from "@/lib/auth";
import { NextResponse } from "next/server";

import { assertPublicUrl } from "@/lib/net-guard";

/**
 * Web page connector.
 *
 * A link pasted into the composer used to travel as bare text, which is no use
 * to a local model - it cannot browse. This fetches the page here and hands
 * back its readable text, so the attachment is actually content.
 */

export const runtime = "nodejs";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 20_000;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 3;

/** Follows redirects by hand so each hop is checked, not just the first. */
async function fetchPublic(target: URL, signal: AbortSignal): Promise<Response> {
  let url = target;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, {
      signal,
      redirect: "manual",
      headers: {
        // Some sites serve a different page, or nothing, without these.
        "User-Agent": "Mozilla/5.0 (compatible; PixeBot/1.0)",
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      },
    });

    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      url = await assertPublicUrl(new URL(location, url).toString());
      continue;
    }

    return res;
  }

  throw new Error("Too many redirects.");
}

/** Crude but dependency-free: drop the markup, keep the words. */
function extractText(html: string): { title: string | null; text: string } {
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
    .replace(/[ \t ]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();

  return { title, text };
}

export async function POST(request: Request) {
  // A server-side fetcher must not be usable by anyone who can reach the
  // server: /api is public in the middleware, so the check is made here.
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  if (Number(request.headers.get("content-length") ?? 0) > 10_000) {
    return NextResponse.json({ error: "Request too large." }, { status: 413 });
  }
  let body: { url?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Expected JSON." }, { status: 400 });
  }

  if (!body.url?.trim()) {
    return NextResponse.json({ error: "No link was sent." }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const url = await assertPublicUrl(body.url.trim());
    const res = await fetchPublic(url, controller.signal);

    if (!res.ok) {
      return NextResponse.json(
        { error: `That page returned ${res.status}.` },
        { status: 502 },
      );
    }

    const type = res.headers.get("content-type") ?? "";
    if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) {
      return NextResponse.json(
        { error: `That link is ${type.split(";")[0] || "not a page"}, not readable text.` },
        { status: 415 },
      );
    }

    // Cap while reading, so a huge page cannot be pulled into memory first.
    const reader = res.body?.getReader();
    if (!reader) {
      return NextResponse.json({ error: "That page was empty." }, { status: 502 });
    }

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

    const html = Buffer.concat(chunks).toString("utf8");
    const { title, text } = extractText(html);

    if (!text) {
      return NextResponse.json(
        { error: "Nothing readable on that page." },
        { status: 422 },
      );
    }

    const truncated = text.length > MAX_CHARS;

    return NextResponse.json({
      url: url.toString(),
      host: url.hostname.replace(/^www\./, ""),
      title: title || url.hostname,
      text: truncated ? `${text.slice(0, MAX_CHARS)}\n… [truncated]` : text,
      truncated,
    });
  } catch (e) {
    const message =
      e instanceof Error && e.name === "AbortError"
        ? "That page took too long to respond."
        : e instanceof Error
          ? e.message
          : "Could not fetch that page.";
    return NextResponse.json({ error: message }, { status: 400 });
  } finally {
    clearTimeout(timer);
  }
}
