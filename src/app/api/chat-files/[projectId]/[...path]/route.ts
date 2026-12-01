import fs from "node:fs/promises";
import path from "node:path";

import { NextResponse } from "next/server";

import { currentUserId } from "@/lib/auth";
import { projectDataDir } from "@/lib/data-files";
import prisma from "@/lib/db";

/**
 * Serves what chat's teams produced (src/agent/chat/): an analysis's charts
 * and script, a written document - all under `.chat-data/<project>/runs/`.
 *
 * Owner only: the files are about the person's data. The path must have the
 * exact shape the teams write - a run folder, optionally `out/`, a plain file
 * name with one of four extensions - so nothing else under .chat-data (the
 * uploaded data itself, another run's scratch files) can be reached, and no
 * traversal is possible. An SVG is served with a CSP that runs nothing; the
 * rest download as text.
 */

export const runtime = "nodejs";

const SHAPE = /^[A-Za-z0-9_-]{1,80}\/(out\/)?[A-Za-z0-9_-]{1,80}\.(svg|cjs|md|csv)$/;

const TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  cjs: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string; path: string[] }> }) {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { projectId, path: parts } = await params;
  const rel = (parts ?? []).join("/");
  if (!SHAPE.test(rel)) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const project = await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
  if (!project) return NextResponse.json({ error: "Not found." }, { status: 404 });

  let root: string;
  try {
    root = path.join(projectDataDir(project.id), "runs");
  } catch {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const file = path.join(root, rel);
  if (path.relative(root, file).startsWith("..")) return NextResponse.json({ error: "Not found." }, { status: 404 });

  try {
    const body = await fs.readFile(file);
    const ext = rel.slice(rel.lastIndexOf(".") + 1);
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": TYPES[ext],
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        ...(ext === "svg"
          ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:" }
          : { "Content-Disposition": `attachment; filename="${path.basename(rel)}"` }),
      },
    });
  } catch {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
}
