import { currentUserId } from "@/lib/auth";
import { NextResponse } from "next/server";

import prisma from "@/lib/db";
import { isProjectBusy } from "@/lib/jobs";
import { readLiveFiles } from "@/lib/run-context";
import { buildProjectArchive } from "@/lib/project-archive";
import { archiveVerification, CHECKS_RUNNING_MESSAGE, exportGate, gateAllows, parseAcknowledgement } from "@/lib/export-gate";
import { localSandboxDirs, workspaceIsSeeded } from "@/inngest/sandbox";
import type { AssetManifestEntry } from "@/lib/taste/types";

export const runtime = "nodejs";

/**
 * A website project's code as a runnable zip - the Download button in the preview.
 *
 * Gated on verification, on the server: a build that has not passed its
 * checks is only handed over when the request says what the user accepted
 * (?accept=warnings or ?accept=blocking). Otherwise the answer is 409 with the
 * verification state, which the UI shows before asking.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }

  const { projectId } = await params;
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true, name: true, mode: true },
  });
  if (!project || project.mode !== "website") {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const fragment = await prisma.fragment.findFirst({
    where: { message: { projectId } },
    orderBy: { createdAt: "desc" },
    select: { files: true, assetManifest: true },
  });

  // Live files are every file written for this project with its newest
  // content; the fragment covers projects built before those were recorded.
  const files = {
    ...((fragment?.files ?? {}) as Record<string, string>),
    ...(await readLiveFiles(projectId)),
  };
  if (!Object.keys(files).length) {
    return NextResponse.json({ error: "Nothing has been built yet." }, { status: 404 });
  }

  const gate = await exportGate(projectId);
  // Not something to accept: the result that decides this is minutes away.
  if (gate.checking) {
    return NextResponse.json({ error: CHECKS_RUNNING_MESSAGE, gate }, { status: 409 });
  }
  const accepted = parseAcknowledgement(new URL(request.url).searchParams.get("accept"));
  if (!gateAllows(gate.requires, accepted)) {
    return NextResponse.json(
      {
        error:
          gate.requires === "warnings"
            ? "This build passed with warnings. Accept them to download it."
            : gate.outcome === "unverified"
              ? "This build has not been verified. Confirm to download it anyway."
              : gate.stale
                ? "The project changed after it was last verified. Confirm to download it anyway, or verify it again."
                : "This build has known blocking problems. Confirm to download it anyway.",
        gate,
      },
      { status: 409 },
    );
  }

  const manifest = Array.isArray(fragment?.assetManifest)
    ? (fragment.assetManifest as unknown as AssetManifestEntry[])
    : [];
  const credits = manifest
    .filter((a) => a.attribution && !/^(cc0|pdm)\b/i.test(a.license ?? ""))
    .map((a) => a.attribution as string);

  const dirs = localSandboxDirs(projectId);
  // Each project has its own workspace now, so this is only asking whether
  // THIS one has a finished build in it - never whether it won a shared slot.
  const ownsWorkspace = (await workspaceIsSeeded(projectId)) && !(await isProjectBusy(projectId));

  const archive = await buildProjectArchive({
    name: project.name,
    files,
    templateDir: dirs?.template ?? null,
    workspaceDir: dirs?.workspace ?? null,
    ownsWorkspace,
    credits,
    verification: archiveVerification(gate),
  });

  const filename =
    project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) ||
    "pixe-site";

  return new NextResponse(new Uint8Array(archive), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
