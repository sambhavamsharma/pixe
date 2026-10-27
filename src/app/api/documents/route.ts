import { currentUserId } from "@/lib/auth";
import { NextResponse } from "next/server";

import prisma from "@/lib/db";
import { chunkText, type ExtractedDocument } from "@/lib/documents";

/**
 * Uploading a document to chat with.
 *
 * The file itself is not kept. Text is extracted, chunked and stored; the
 * bytes are thrown away, which keeps a scanned 40MB PDF from becoming 40MB of
 * database for the sake of the 60KB of words inside it.
 */

export const runtime = "nodejs";

/** Enough for a long report; past this the extraction cost stops being worth it. */
const MAX_BYTES = 25 * 1024 * 1024;

/** A document with less text than this is almost certainly a failed extraction. */
const MIN_CHARS = 20;

const extensionOf = (name: string) =>
  name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/**
 * Pull readable text out of a file.
 *
 * PDF and DOCX need real parsers; everything else that is text already is
 * decoded as UTF-8, which covers markdown, csv, source code and plain text.
 */
async function extract(file: File): Promise<ExtractedDocument> {
  const extension = extensionOf(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (extension === "pdf" || file.type === "application/pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(bytes);
    // Per page, not merged: a page number is worth keeping, and an answer
    // that can cite one is far easier to check against the original.
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [text];
    return { kind: "pdf", text: pages.join("\n\n"), pages };
  }

  if (extension === "docx") {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({
      buffer: Buffer.from(bytes),
    });
    return { kind: "docx", text: value };
  }

  return { kind: "text", text: new TextDecoder().decode(bytes) };
}

export async function POST(request: Request) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart form data." },
      { status: 400 },
    );
  }

  const file = form.get("file");
  const projectId = String(form.get("projectId") ?? "");

  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file was sent." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      {
        error: `That file is ${(file.size / 1024 / 1024).toFixed(1)}MB; the limit is 25MB.`,
      },
      { status: 413 },
    );
  }

  // Ownership, not just authentication: a project id is guessable.
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  let extracted: ExtractedDocument;
  try {
    extracted = await extract(file);
  } catch (e) {
    console.warn("[documents] extraction failed:", (e as Error)?.message);
    return NextResponse.json(
      { error: `Could not read ${file.name}. It may be corrupt or password-protected.` },
      { status: 422 },
    );
  }

  const text = extracted.text.replace(/\r\n/g, "\n").trim();
  if (text.length < MIN_CHARS) {
    return NextResponse.json(
      {
        error:
          `No text could be read from ${file.name}. A scanned PDF is images, ` +
          `not text, and would need OCR.`,
      },
      { status: 422 },
    );
  }

  // Page-aware when the format has pages, so a passage can cite one.
  const chunks = chunkText(text, extracted.pages);

  /*
   * Replace rather than accumulate.
   *
   * React runs effects twice in development and a picker can fire twice, so
   * the same file landed as two identical rows - doubling what retrieval had
   * to rank, and letting the same passage appear twice in one answer.
   */
  await prisma.document.deleteMany({
    where: { projectId: project.id, name: file.name },
  });

  const document = await prisma.document.create({
    data: {
      projectId: project.id,
      name: file.name,
      kind: extracted.kind,
      chars: text.length,
      text,
      chunks: JSON.stringify(chunks),
    },
    select: { id: true, name: true, kind: true, chars: true },
  });

  return NextResponse.json({ ...document, passages: chunks.length });
}
