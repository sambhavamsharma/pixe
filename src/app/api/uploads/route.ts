import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { currentUserId } from "@/lib/auth";
import { NextResponse } from "next/server";

/**
 * Image uploads for the composer.
 *
 * Files land in .uploads/ at the project root rather than public/, because
 * public/ is a build-time snapshot and files written into it at runtime are not
 * reliably served. They are read back out by the sibling [name] route.
 */

export const runtime = "nodejs";

const UPLOAD_DIR = path.join(process.cwd(), ".uploads");

const MAX_BYTES = 8 * 1024 * 1024;

/** Only formats a browser will render, mapped to the extension we store. */
const ALLOWED: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

export async function POST(request: Request) {
  // /api is public in the middleware, so uploads check the session themselves.
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  // Refused before the body is read: formData() buffers all of it.
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES + 64 * 1024) {
    return NextResponse.json({ error: "That image is larger than the 8MB limit." }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart form data." }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file was sent." }, { status: 400 });
  }

  const ext = ALLOWED[file.type];
  if (!ext) {
    return NextResponse.json(
      { error: `Unsupported type ${file.type || "(none)"}. Use PNG, JPEG, WebP, GIF or SVG.` },
      { status: 415 },
    );
  }

  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: `That image is ${(file.size / 1024 / 1024).toFixed(1)}MB; the limit is 8MB.` },
      { status: 413 },
    );
  }

  // The stored name is generated, never taken from the client, so a crafted
  // filename cannot escape the directory or overwrite anything.
  const name = `${randomUUID()}.${ext}`;

  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(
    path.join(UPLOAD_DIR, name),
    Buffer.from(await file.arrayBuffer()),
  );

  return NextResponse.json({
    name,
    url: `/api/uploads/${name}`,
    originalName: file.name,
    size: file.size,
  });
}
