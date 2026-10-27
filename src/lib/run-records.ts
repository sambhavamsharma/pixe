import prisma from "./db";
import { currentGeneration, nextGeneration } from "./checkpoints";
import { isProjectBusy } from "./jobs";
import { currentRunId } from "./run-context";

/**
 * Persisted run records, and recovery of runs a restart interrupted.
 *
 * A run is an async loop inside the server process. When the process stops,
 * the run stops with it - and nothing used to say so: the UI kept a spinner
 * and a turn counter for work that no longer existed, and the "stage" the run
 * was in was gone. Each run now has a row that records its stages as they
 * happen; a row still marked running that this process does not own is, by
 * definition, interrupted, and is reported as such with the usual Resume.
 *
 * This is detection and resumption, not crash-safe replay. Resuming re-sends
 * the instruction and the pipeline continues from what is on disk, which the
 * website and repo runners already do (they carry the files and commits of a
 * stopped run forward). Nothing is re-executed from a recorded step.
 */

const MAX_STEPS = 200;

export type RunStatus = "running" | "completed" | "failed" | "cancelled" | "interrupted";

/** Pipeline kinds that write to the workspace, and so take a new generation. */
const WRITERS = new Set(["website", "repo", "repair", "restore", "edit"]);

export async function startRun(projectId: string, kind: string): Promise<{ runId: string | null; generation: number }> {
  try {
    const generation = WRITERS.has(kind) ? await nextGeneration(projectId) : await currentGeneration(projectId);
    const row = await prisma.run.create({ data: { projectId, kind, generation, status: "running", stage: "Starting" } });
    return { runId: row.id, generation };
  } catch (e) {
    console.warn("[runs] could not record a run:", (e as Error)?.message);
    return { runId: null, generation: await currentGeneration(projectId).catch(() => 0) };
  }
}

interface StepRecord {
  id: string;
  status: "running" | "completed" | "failed";
  startedAt: string;
  ms?: number;
  error?: string;
}

/** Appends a stage to the run's history, and marks it as the current stage. */
export async function recordStep(
  runId: string | null,
  id: string,
  status: StepRecord["status"],
  extra: { ms?: number; error?: string } = {},
): Promise<void> {
  if (!runId) return;
  try {
    const row = await prisma.run.findUnique({ where: { id: runId }, select: { steps: true } });
    let steps: StepRecord[] = [];
    try {
      steps = JSON.parse(row?.steps ?? "[]") as StepRecord[];
    } catch {
      steps = [];
    }
    const open = status !== "running" ? steps.findLastIndex((s) => s.id === id && s.status === "running") : -1;
    if (open >= 0) steps[open] = { ...steps[open], status, ...extra };
    else steps.push({ id, status, startedAt: new Date().toISOString(), ...extra });
    if (steps.length > MAX_STEPS) steps = steps.slice(-MAX_STEPS);
    await prisma.run.update({
      where: { id: runId },
      data: { steps: JSON.stringify(steps), stage: id, heartbeatAt: new Date() },
    });
  } catch (e) {
    console.warn("[runs] could not record a step:", (e as Error)?.message);
  }
}

export async function finishRun(runId: string | null, status: RunStatus, error?: string): Promise<void> {
  if (!runId) return;
  try {
    await prisma.run.update({
      where: { id: runId },
      data: { status, error: error?.slice(0, 2000) ?? null, completedAt: new Date(), stage: null },
    });
  } catch (e) {
    console.warn("[runs] could not finish a run:", (e as Error)?.message);
  }
}

/**
 * The stand-in for Inngest's step API that every runner uses.
 *
 * It used to be a bare pass-through. It still runs the step directly - there
 * is no replay - but now records each stage against the run, so an interrupted
 * run says where it stopped, and the history shows what it did.
 */
export function recordingSteps() {
  return {
    run: async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
      const runId = currentRunId();
      const started = Date.now();
      await recordStep(runId, id, "running");
      try {
        const result = await fn();
        void recordStep(runId, id, "completed", { ms: Date.now() - started });
        return result;
      } catch (e) {
        void recordStep(runId, id, "failed", { ms: Date.now() - started, error: (e as Error)?.message });
        throw e;
      }
    },
  };
}

const PIPELINE_KINDS = new Set(["chat", "website", "repo"]);

/**
 * Marks runs that no live process owns as interrupted, and tells the user.
 *
 * Called when a project is looked at. Cheap: one indexed query for rows still
 * marked running, and usually none.
 */
export async function recoverInterruptedRuns(projectId: string): Promise<number> {
  let recovered = 0;
  try {
    const stale = await prisma.run.findMany({ where: { projectId, status: "running" } });
    // Runs happen in the worker now, so "is it still going" is the queue's to say,
    // not this process's memory. A job waiting for a worker to restart will resume.
    if (stale.length && (await isProjectBusy(projectId))) return 0;
    for (const run of stale) {
      const claimed = await prisma.run.updateMany({
        where: { id: run.id, status: "running" },
        data: { status: "interrupted", completedAt: new Date(), error: "The server stopped while this run was in progress." },
      });
      if (!claimed.count) continue; // Another request recovered it first.
      recovered += 1;

      await prisma.project.update({ where: { id: projectId }, data: { liveProgress: null } }).catch(() => {});
      await prisma.activityEvent
        .create({
          data: {
            projectId,
            phase: "done",
            label: "Interrupted",
            detail: run.stage ? `stopped during: ${run.stage}` : "the server stopped mid-run",
          },
        })
        .catch(() => {});

      if (PIPELINE_KINDS.has(run.kind)) {
        // CANCELLED is what the Resume control keys off, and a resume is
        // exactly the right offer: the work done so far is still on disk.
        await prisma.message
          .create({
            data: {
              projectId,
              role: "ASSISTANT",
              type: "CANCELLED",
              content:
                "This run was interrupted - the server stopped while it was working" +
                (run.stage ? ` (during "${run.stage}")` : "") +
                ". Files written so far are kept. Resume to carry on from here.",
            },
          })
          .catch(() => {});
      }
      if (run.kind === "verify" || run.kind === "repair") {
        await prisma.qualityRun
          .updateMany({
            where: { projectId, status: "running" },
            data: { status: "error", error: "Interrupted: the server stopped during verification.", completedAt: new Date(), stage: null },
          })
          .catch(() => {});
      }
    }
  } catch (e) {
    console.warn("[runs] recovery failed:", (e as Error)?.message);
  }
  return recovered;
}
