import { currentUserId } from "@/lib/auth";
import { NextResponse } from "next/server";

import { readPublicPage, WebReadError } from "@/lib/web-read";

/**
 * Web page connector.
 *
 * A link pasted into the composer used to travel as bare text, which is no use
 * to a local model - it cannot browse. This fetches the page here and hands
 * back its readable text, so the attachment is actually content. The fetching
 * itself (public addresses only, every redirect checked, size and time
 * limits) is shared with chat's research reader: src/lib/web-read.ts.
 */

export const runtime = "nodejs";

const MAX_CHARS = 20_000;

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

  try {
    const { url, title, text } = await readPublicPage(body.url);
    const truncated = text.length > MAX_CHARS;
    return NextResponse.json({
      url: url.toString(),
      host: url.hostname.replace(/^www\./, ""),
      title,
      text: truncated ? `${text.slice(0, MAX_CHARS)}\n… [truncated]` : text,
      truncated,
    });
  } catch (e) {
    const status = e instanceof WebReadError ? e.status : 400;
    const message = e instanceof Error ? e.message : "Could not fetch that page.";
    return NextResponse.json({ error: message }, { status });
  }
}
