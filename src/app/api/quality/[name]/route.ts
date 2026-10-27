import { currentUserId } from "@/lib/auth";
import { NextResponse } from "next/server";

import prisma from "@/lib/db";
import { QUALITY_ARTIFACT_NAME, readQualityScreenshot } from "@/lib/quality-artifacts";

export const runtime = "nodejs";

/**
 * A verification screenshot, for the owner of the project whose report names
 * it. The name alone is not enough: it is a picture of a site that has not
 * necessarily been published.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { name } = await params;
  if (!QUALITY_ARTIFACT_NAME.test(name)) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const run = await prisma.qualityRun.findFirst({
    where: { report: { contains: name } },
    select: { projectId: true },
  });
  const owned = run && (await prisma.project.findFirst({ where: { id: run.projectId, userId }, select: { id: true } }));
  if (!owned) return NextResponse.json({ error: "Not found." }, { status: 404 });

  try {
    const png = await readQualityScreenshot(name);
    return new NextResponse(new Uint8Array(png), {
      headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=31536000, immutable" },
    });
  } catch {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
}
