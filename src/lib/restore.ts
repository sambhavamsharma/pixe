import { syncDatabase } from "@/agent/backend-builder";
import { connectSandbox } from "@/inngest/sandbox";

import {
  applyPlan,
  checkpointVersionMetadata,
  createCheckpoint,
  loadCheckpoint,
  manifestOf,
  planRestore,
  parseManifest,
  readVersionFiles,
  saveWebsiteVersion,
  syncLiveFilesAfterRestore,
} from "./checkpoints";
import prisma from "./db";
import { finishRun, startRun } from "./run-records";
import { markRunActive, markRunFinished, readLiveFiles } from "./run-context";

/**
 * Put a checkpoint back - shared by the History tab's Restore and the Undo on
 * a reply.
 *
 * The caller has already checked ownership and that nothing else is running.
 * The current state is checkpointed first, so the restore can itself be
 * undone. Only files Pixe wrote are ever deleted; a file the user added by
 * hand is kept and reported. The project's generation moves on (startRun), so
 * any older run's pending rollback will refuse to write over this, and the
 * previous verification is marked stale until the restored version is
 * verified.
 */
export async function restoreCheckpoint(projectId: string, checkpointId: string, activityLabel = "Restored a previous version") {
  const loaded = await loadCheckpoint(checkpointId, projectId);
  if (!loaded) return null;

  markRunActive(projectId);
  const { runId, generation } = await startRun(projectId, "restore");
  try {
    const sandbox = await connectSandbox(`local:${projectId}`, projectId);
    const current = await readVersionFiles(sandbox);
    const undo = await createCheckpoint({
      projectId,
      kind: "pre-restore",
      label: `Before restoring "${loaded.row.label}"`,
      files: current.files,
      version: { assets: current.assets },
      generation,
      runId,
    });

    const repairs = await prisma.repairAttempt.findMany({
      where: { qualityRun: { projectId } },
      select: { filesChanged: true },
    });
    const pixeOwned = new Set<string>([
      ...Object.keys(await readLiveFiles(projectId)),
      ...repairs.flatMap((r) => parseJsonArray(r.filesChanged) as string[]),
    ]);
    if (checkpointVersionMetadata(loaded.row.manifest)?.assets) {
      const pastVersions = await prisma.checkpoint.findMany({
        where: { projectId, kind: { in: ["version", "pre-edit", "pre-run"] } },
        select: { manifest: true },
      });
      for (const saved of pastVersions) {
        for (const file of Object.keys(parseManifest(saved.manifest))) {
          if (file.startsWith("public/uploads/")) pixeOwned.add(file);
        }
      }
    }
    const plan = planRestore({ target: loaded.manifest, current: manifestOf(current.files), pixeOwned });
    const applied = await applyPlan(sandbox, plan);
    await syncLiveFilesAfterRestore(projectId, applied.written, applied.deleted);
    if ("prisma/schema.prisma" in applied.written) await syncDatabase(sandbox);
    await saveWebsiteVersion({
      projectId, kind: "version", label: activityLabel, generation, runId,
      sandbox, restoredFrom: loaded.row.id,
      request: `Restore the files from revision ${loaded.row.generation}.`,
    });

    await prisma.activityEvent.create({
      data: {
        projectId,
        phase: "done",
        label: activityLabel,
        detail: `${loaded.row.label}: ${Object.keys(applied.written).length} written, ${applied.deleted.length} removed, ${plan.kept.length} kept`,
      },
    });
    await finishRun(runId, "completed");
    return {
      label: loaded.row.label,
      written: Object.keys(applied.written),
      deleted: applied.deleted,
      kept: plan.kept,
      undoCheckpointId: undo.id,
      generation,
    };
  } catch (e) {
    await finishRun(runId, "failed", (e as Error).message);
    throw e;
  } finally {
    markRunFinished(projectId);
  }
}

function parseJsonArray(raw: string): unknown[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
