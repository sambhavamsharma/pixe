import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { syncDatabase } from "@/agent/backend-builder";
import { runQualityTask } from "@/agent/run-quality-task";
import { connectSandbox, IS_LOCAL_SANDBOX } from "@/inngest/sandbox";
import { readStoredSpec } from "@/lib/app-spec/parse";
import { validateAppSpec } from "@/lib/app-spec/schema";
import {
  applyPlan,
  createCheckpoint,
  diffManifests,
  loadCheckpoint,
  manifestOf,
  parseManifest,
  planRestore,
  readBlob,
  readWorkspaceFiles,
  syncLiveFilesAfterRestore,
  unifiedDiff,
} from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { exportGate } from "@/lib/export-gate";
import { parseReport } from "@/lib/quality-store";
import { isRunActive, markRunActive, markRunFinished, readLiveFiles } from "@/lib/run-context";
import { finishRun, recoverInterruptedRuns, startRun } from "@/lib/run-records";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * Verification, repair, version history and the app spec, for the project page.
 *
 * Every procedure checks that the project belongs to the caller before it
 * reads or changes anything, and every run or restore refuses while another
 * operation owns the workspace - the same guard a build uses.
 */

const MAX_PATCH_FILES = 25;
const MAX_PATCH_CHARS = 20_000;

async function ownedProject(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true, mode: true, appSpec: true, knownGoodCheckpointId: true, generation: true, liveFiles: true },
  });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project;
}

const runSummary = (r: {
  id: string;
  trigger: string;
  status: string;
  outcome: string | null;
  stage: string | null;
  error: string | null;
  passed: number;
  failed: number;
  skipped: number;
  errored: number;
  blocking: number;
  warnings: number;
  generation: number;
  startedAt: Date;
  completedAt: Date | null;
}) => ({
  id: r.id,
  trigger: r.trigger,
  status: r.status,
  outcome: r.outcome,
  stage: r.stage,
  error: r.error,
  counts: { passed: r.passed, failed: r.failed, skipped: r.skipped, errored: r.errored, blocking: r.blocking, warnings: r.warnings },
  generation: r.generation,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
});

const parseJsonArray = (raw: string): unknown[] => {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

export const qualityRouter = createTRPCRouter({
  /** The newest verification, its repair attempts, the export gate and the newest export check. */
  latest: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await ownedProject(input.projectId, ctx.auth.userId);
    await recoverInterruptedRuns(project.id);
    const [run, exportRun, gate] = await Promise.all([
      prisma.qualityRun.findFirst({
        where: { projectId: project.id, trigger: { not: "export" } },
        orderBy: { startedAt: "desc" },
        include: { attempts: { orderBy: { attempt: "asc" } } },
      }),
      prisma.qualityRun.findFirst({ where: { projectId: project.id, trigger: "export" }, orderBy: { startedAt: "desc" } }),
      exportGate(project.id),
    ]);
    return {
      active: isRunActive(project.id),
      run: run ? runSummary(run) : null,
      report: run ? parseReport(run.report) : null,
      attempts: (run?.attempts ?? []).map((a) => ({
        id: a.id,
        attempt: a.attempt,
        strategy: a.strategy,
        outcome: a.outcome,
        targets: parseJsonArray(a.targets) as { key: string; class: string; message: string; file?: string; route?: string }[],
        filesChanged: parseJsonArray(a.filesChanged) as string[],
        beforeBlocking: a.beforeBlocking,
        afterBlocking: a.afterBlocking,
        rollbackReason: a.rollbackReason,
        checkpointBeforeId: a.checkpointBeforeId,
        checkpointAfterId: a.checkpointAfterId,
        startedAt: a.startedAt,
        completedAt: a.completedAt,
      })),
      exportCheck: exportRun ? { ...runSummary(exportRun), report: parseReport(exportRun.report) } : null,
      gate,
      knownGoodCheckpointId: project.knownGoodCheckpointId,
    };
  }),

  runs: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await ownedProject(input.projectId, ctx.auth.userId);
    const runs = await prisma.qualityRun.findMany({ where: { projectId: project.id }, orderBy: { startedAt: "desc" }, take: 15 });
    return runs.map(runSummary);
  }),

  /** Start a verification, a repair or an export check in the background. */
  start: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), kind: z.enum(["verify", "repair", "export-check"]) }))
    .mutation(async ({ input, ctx }) => {
      const project = await ownedProject(input.projectId, ctx.auth.userId);
      if (project.mode !== "website") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only website projects have a generated app to verify." });
      }
      if (isRunActive(project.id)) {
        throw new TRPCError({ code: "CONFLICT", message: "Something is already running on this project." });
      }
      void runQualityTask({ projectId: project.id, kind: input.kind }).catch((e) => console.error("quality task failed", e));
      return { ok: true };
    }),

  checkpoints: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await ownedProject(input.projectId, ctx.auth.userId);
    const rows = await prisma.checkpoint.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: { id: true, kind: true, label: true, fileCount: true, bytes: true, generation: true, createdAt: true, runId: true },
    });
    return rows.map((r) => ({ ...r, knownGood: r.id === project.knownGoodCheckpointId }));
  }),

  /**
   * What differs between a checkpoint and the current workspace (or another
   * checkpoint): which files, and a unified diff for each, bounded.
   */
  diff: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), checkpointId: z.string().min(1), against: z.string().min(1).default("current") }))
    .query(async ({ input, ctx }) => {
      const project = await ownedProject(input.projectId, ctx.auth.userId);
      const from = await prisma.checkpoint.findFirst({ where: { id: input.checkpointId, projectId: project.id } });
      if (!from) throw new TRPCError({ code: "NOT_FOUND", message: "Checkpoint not found" });
      const fromManifest = parseManifest(from.manifest);

      let toManifest: Record<string, string>;
      let toContent: (p: string) => Promise<string | null>;
      if (input.against === "current") {
        if (!IS_LOCAL_SANDBOX) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Comparing with the live workspace needs the local sandbox." });
        const sandbox = await connectSandbox(`local:${project.id}`, project.id);
        const files = await readWorkspaceFiles(sandbox);
        toManifest = manifestOf(files);
        toContent = async (p) => files[p] ?? null;
      } else {
        const to = await prisma.checkpoint.findFirst({ where: { id: input.against, projectId: project.id } });
        if (!to) throw new TRPCError({ code: "NOT_FOUND", message: "Checkpoint not found" });
        toManifest = parseManifest(to.manifest);
        toContent = async (p) => (toManifest[p] ? readBlob(toManifest[p]) : null);
      }

      const d = diffManifests(fromManifest, toManifest);
      const changed = [...d.modified, ...d.added, ...d.removed];
      const patches: { file: string; status: "modified" | "added" | "removed"; patch: string; truncated: boolean }[] = [];
      for (const file of changed.slice(0, MAX_PATCH_FILES)) {
        const before = fromManifest[file] ? await readBlob(fromManifest[file]) : null;
        const after = await toContent(file);
        const patch = unifiedDiff(file, before, after);
        patches.push({
          file,
          status: d.added.includes(file) ? "added" : d.removed.includes(file) ? "removed" : "modified",
          patch: patch.slice(0, MAX_PATCH_CHARS),
          truncated: patch.length > MAX_PATCH_CHARS,
        });
      }
      return { ...d, patches, omitted: Math.max(0, changed.length - MAX_PATCH_FILES) };
    }),

  /**
   * Put a checkpoint back.
   *
   * Never while anything else is running. The current state is checkpointed
   * first, so the restore can itself be undone. Only files Pixe wrote are
   * ever deleted; a file the user added by hand is kept and reported. The
   * project's generation moves on, so any older run's pending rollback will
   * refuse to write over this, and the previous verification is marked stale
   * until the restored version is verified.
   */
  restore: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), checkpointId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const project = await ownedProject(input.projectId, ctx.auth.userId);
      if (!IS_LOCAL_SANDBOX) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Restoring needs the local sandbox." });
      if (isRunActive(project.id)) {
        throw new TRPCError({ code: "CONFLICT", message: "Wait for the current run to finish before restoring." });
      }
      const loaded = await loadCheckpoint(input.checkpointId, project.id).catch((e) => {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: (e as Error).message });
      });
      if (!loaded) throw new TRPCError({ code: "NOT_FOUND", message: "Checkpoint not found" });

      markRunActive(project.id);
      const { runId, generation } = await startRun(project.id, "restore");
      try {
        const sandbox = await connectSandbox(`local:${project.id}`, project.id);
        const current = await readWorkspaceFiles(sandbox);
        const undo = await createCheckpoint({
          projectId: project.id,
          kind: "pre-restore",
          label: `Before restoring "${loaded.row.label}"`,
          files: current,
          generation,
          runId,
        });

        const repairs = await prisma.repairAttempt.findMany({
          where: { qualityRun: { projectId: project.id } },
          select: { filesChanged: true },
        });
        const pixeOwned = new Set<string>([
          ...Object.keys(await readLiveFiles(project.id)),
          ...repairs.flatMap((r) => parseJsonArray(r.filesChanged) as string[]),
        ]);
        const plan = planRestore({ target: loaded.manifest, current: manifestOf(current), pixeOwned });
        const applied = await applyPlan(sandbox, plan);
        await syncLiveFilesAfterRestore(project.id, applied.written, applied.deleted);
        if ("prisma/schema.prisma" in applied.written) await syncDatabase(sandbox);

        await prisma.activityEvent.create({
          data: {
            projectId: project.id,
            phase: "done",
            label: "Restored a previous version",
            detail: `${loaded.row.label}: ${Object.keys(applied.written).length} written, ${applied.deleted.length} removed, ${plan.kept.length} kept`,
          },
        });
        await finishRun(runId, "completed");
        return {
          written: Object.keys(applied.written),
          deleted: applied.deleted,
          kept: plan.kept,
          undoCheckpointId: undo.id,
        };
      } catch (e) {
        await finishRun(runId, "failed", (e as Error).message);
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `Restore failed: ${(e as Error).message}` });
      } finally {
        markRunFinished(project.id);
      }
    }),

  /** The app spec, with each acceptance criterion's latest result. */
  spec: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await ownedProject(input.projectId, ctx.auth.userId);
    const spec = readStoredSpec(project.appSpec);
    if (!spec) return { spec: null, results: {} as Record<string, { status: string; message: string }> };
    const run = await prisma.qualityRun.findFirst({
      where: { projectId: project.id, status: "completed", trigger: { not: "export" } },
      orderBy: { startedAt: "desc" },
      select: { report: true },
    });
    const report = parseReport(run?.report ?? null);
    const results: Record<string, { status: string; message: string }> = {};
    for (const c of report?.checks ?? []) {
      if (c.id.startsWith("acceptance:") || c.id.startsWith("spec:")) results[c.id] = { status: c.status, message: c.message };
    }
    return { spec, results };
  }),

  /** Replace the spec after validating it; the next build regenerates the data layer from it. */
  updateSpec: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), spec: z.unknown() }))
    .mutation(async ({ input, ctx }) => {
      const project = await ownedProject(input.projectId, ctx.auth.userId);
      const checked = validateAppSpec(input.spec);
      if (!checked.ok) throw new TRPCError({ code: "BAD_REQUEST", message: checked.errors.slice(0, 8).join("\n") });
      await prisma.project.update({ where: { id: project.id }, data: { appSpec: JSON.stringify(checked.spec) } });
      return { ok: true };
    }),
});
