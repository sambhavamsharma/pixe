import os from "node:os";
import { isChatIntent } from "@/lib/chat-intent";

import { runProjectTask } from "@/agent";
import { runQualityTask, verifyInBackground, type QualityTaskKind } from "@/agent/run-quality-task";
import prisma from "@/lib/db";
import { replaceImageOp, replaceTextOp, restoreOp, restorePreviewOp, undoOp, type ReplaceTextInput } from "@/lib/edit-ops";
import { encodeJobError, enqueueJob, WORKER_STALE_MS, type JobKind } from "@/lib/jobs";
import { backgroundSettled, clearCancel, hasBackgroundWork, requestCancel } from "@/lib/run-context";
import { runOperatorTick } from "@/modules/operator/server/runtime";
import { captureOperatorRevision } from "@/modules/operator/server/comparison";
import { startApprovedWebsiteRun } from "@/modules/operator/server/website";

/**
 * The worker's side of the job queue (src/lib/jobs.ts): claim queued jobs, run
 * them, report through the row.
 *
 * It runs in its own process (`npm run worker`, src/worker/index.ts), so a
 * restart or code reload of the web server no longer touches a build. With
 * no separate worker configured it runs inside the web server instead
 * (src/instrumentation.ts) - the same queue and the same rules, only without
 * that isolation - and steps aside as soon as a separate worker is running.
 *
 * Rules:
 *   - one job per project at a time; the oldest queued job of a free project goes first;
 *   - at most PIXE_MAX_JOBS (default 3) jobs at once, background checks included -
 *     a build, its preview server, a production build and a browser are a lot for one machine;
 *   - a stop requested by the web server reaches the job within a second;
 *   - a job a dead worker left behind is picked up again once: a build resumes
 *     from the files already written, its unfinished checks are re-run.
 */

const TICK_MS = 1000;
const HEARTBEAT_EVERY = 5;
const RECOVER_EVERY = 10;
const MAX_ATTEMPTS = 2;

type Executor = (projectId: string, payload: Record<string, unknown>, jobId: string) => Promise<unknown>;

/*
 * What each kind of job does. Anything that leaves background work behind -
 * a build's full checks, the re-check after an edit - is noticed afterwards:
 * the job is marked "background" (its result is already shown, and a new
 * message may take over) until that work ends.
 */
const EXECUTORS: Record<JobKind, Executor> = {
  "project-task": async (projectId, p) =>
    runProjectTask({
      projectId,
      value: String(p.value ?? ""),
      intent: isChatIntent(p.intent) ? p.intent : undefined,
      // Only ever the shape the local-fallback procedure writes.
      providerOverride: isProviderOverride(p.providerOverride) ? p.providerOverride : undefined,
    }),
  "operator-website": async (projectId, p, jobId) => {
    if (typeof p.operatorId !== "string" || typeof p.workId !== "string") throw new Error("The Operator website job is missing its approval.");
    const { operatorId, workId } = p;
    return runProjectTask({ projectId, value: "", operatorJobId: jobId, prepareWebsiteRun: async () => {
      const prepared = await startApprovedWebsiteRun({ projectId, jobId, operatorId, workId });
      await captureOperatorRevision(jobId, "before").catch(() => {});
      return prepared;
    } });
  },
  quality: async (projectId, p) => runQualityTask({ projectId, kind: (p.kind as QualityTaskKind) ?? "verify" }),
  "verify-after-edit": async (projectId) => verifyInBackground(projectId),
  "edit-text": async (projectId, p) => {
    const result = await replaceTextOp({ ...(p as unknown as ReplaceTextInput), projectId });
    verifyInBackground(projectId);
    return result;
  },
  "edit-image": async (projectId, p) => {
    const result = await replaceImageOp({ projectId, src: String(p.src), upload: String(p.upload) });
    verifyInBackground(projectId);
    return result;
  },
  undo: async (projectId, p) => {
    const result = await undoOp({ projectId, messageId: String(p.messageId) });
    verifyInBackground(projectId);
    return result;
  },
  restore: async (projectId, p) => {
    const result = await restoreOp({ projectId, checkpointId: String(p.checkpointId) });
    verifyInBackground(projectId);
    return result;
  },
  "restore-preview": async (projectId) => restorePreviewOp({ projectId }),
};

/** Jobs a person is waiting on in the web server: an interrupted one is reported, never silently re-run. */
function isProviderOverride(v: unknown): v is { provider: "ollama"; model: string } {
  const o = v as { provider?: unknown; model?: unknown } | null;
  return Boolean(o && o.provider === "ollama" && typeof o.model === "string" && o.model.length > 0 && o.model.length < 200);
}

const REQUESTS = new Set<string>(["edit-text", "edit-image", "undo", "restore", "restore-preview"]);

interface ConsumerHandle {
  workerId: string;
  stop: () => Promise<void>;
}

const g = globalThis as unknown as { __pixeConsumer?: ConsumerHandle };

export function startJobConsumer(opts: { mode: "inline" | "external"; maxConcurrent?: number }): ConsumerHandle {
  if (g.__pixeConsumer) return g.__pixeConsumer;

  const workerId = `${opts.mode}:${os.hostname()}:${process.pid}`;
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? Number(process.env.PIXE_MAX_JOBS ?? 3));
  const running = new Map<string, { projectId: string; kind: string; stopSent: boolean }>();
  let ticks = 0;
  let busy = false;
  let stopped = false;
  let operatorTick: Promise<void> | undefined;

  const log = (msg: string) => console.log(`[worker ${opts.mode}] ${msg}`);

  const heartbeat = () =>
    prisma.workerHeartbeat.upsert({
      where: { id: workerId },
      create: { id: workerId, pid: process.pid, mode: opts.mode, jobs: JSON.stringify([...running.keys()]) },
      update: { heartbeatAt: new Date(), jobs: JSON.stringify([...running.keys()]) },
    });

  /** An inline worker gives way to a separate one - two would race for the same project. */
  const separateWorkerAlive = async () => {
    if (opts.mode !== "inline") return false;
    const other = await prisma.workerHeartbeat.findFirst({
      where: { mode: "external", heartbeatAt: { gt: new Date(Date.now() - WORKER_STALE_MS) } },
    });
    return Boolean(other);
  };

  /** Pick up what a dead worker left. */
  const recover = async () => {
    const liveWorkers = new Set(
      (await prisma.workerHeartbeat.findMany({ where: { heartbeatAt: { gt: new Date(Date.now() - WORKER_STALE_MS) } }, select: { id: true } })).map((w) => w.id),
    );
    liveWorkers.add(workerId);
    // Rows of workers long gone - every restart leaves one - would otherwise pile up on the status page.
    await prisma.workerHeartbeat.deleteMany({ where: { heartbeatAt: { lt: new Date(Date.now() - 60 * 60_000) } } });
    const orphans = await prisma.job.findMany({ where: { status: { in: ["running", "background"] } } });
    for (const job of orphans) {
      if (job.workerId && liveWorkers.has(job.workerId)) continue;
      // The build it was part of is over; its Run row would otherwise sit at "running" forever.
      await prisma.run.updateMany({
        where: { projectId: job.projectId, status: "running" },
        data: { status: "interrupted", completedAt: new Date(), error: "The worker stopped while this was running." },
      });
      // So would the verification it was in the middle of, and the Checks tab would list it as running.
      await prisma.qualityRun.updateMany({
        where: { projectId: job.projectId, status: "running" },
        data: { status: "error", stage: null, completedAt: new Date(), error: "Interrupted by a worker restart" },
      });

      if (job.kind === "operator-website") {
        await prisma.job.update({
          where: { id: job.id },
          data: {
            status: job.stopRequested ? "cancelled" : "failed", finishedAt: new Date(),
            error: encodeJobError(new Error("The website job was interrupted. Review the preview and approve a fresh request.")),
          },
        });
        continue;
      }

      if (job.status === "background") {
        // The result was already delivered; only its checks were cut short, so they run again.
        await prisma.job.update({ where: { id: job.id }, data: { status: "done", finishedAt: new Date() } });
        await enqueueJob(job.projectId, "verify-after-edit");
        await note(job.projectId, "Re-running the checks", "they were cut short by a restart");
        continue;
      }
      if (!REQUESTS.has(job.kind) && job.attempts < MAX_ATTEMPTS) {
        await prisma.job.update({ where: { id: job.id }, data: { status: "queued", workerId: null, stopRequested: false } });
        await note(job.projectId, "Picking up where it left off", "the worker restarted; files already written are kept");
        log(`requeued ${job.kind} ${job.id} after a restart`);
        continue;
      }
      await prisma.job.update({
        where: { id: job.id },
        data: { status: "failed", finishedAt: new Date(), error: encodeJobError(new Error("Interrupted by a restart - try again.")) },
      });
      if (job.kind === "project-task") {
        await prisma.message.create({
          data: { projectId: job.projectId, role: "ASSISTANT", type: "CANCELLED", content: "This run was interrupted twice by a restart. The files written so far are kept - press Resume to carry on." },
        });
      }
    }
  };

  const note = (projectId: string, label: string, detail?: string) =>
    prisma.activityEvent.create({ data: { projectId, phase: "setup", label, detail: detail ?? null } }).catch(() => {});

  const execute = async (job: { id: string; projectId: string; kind: string; payload: string }) => {
    const executor = EXECUTORS[job.kind as JobKind];
    running.set(job.id, { projectId: job.projectId, kind: job.kind, stopSent: false });
    // A stop meant for the last job on this project must not stop this one.
    clearCancel(job.projectId);
    try {
      if (!executor) throw new Error(`Unknown job kind "${job.kind}"`);
      const payload = JSON.parse(job.payload || "{}") as Record<string, unknown>;
      const result = await executor(job.projectId, payload, job.id);
      const encoded = result === undefined ? null : JSON.stringify(result);
      if (hasBackgroundWork(job.projectId)) {
        // The answer is out; what is left are checks a newer job may stop.
        await prisma.job.update({ where: { id: job.id }, data: { status: "background", result: encoded } });
        await backgroundSettled(job.projectId);
      }
      if (job.kind === "operator-website" || job.kind === "quality") await captureOperatorRevision(job.id, "after").catch(() => {});
      const cancelled = job.kind === "operator-website" && await prisma.job.findFirst({
        where: { id: job.id, stopRequested: true }, select: { id: true },
      });
      await prisma.job.update({ where: { id: job.id }, data: { status: cancelled ? "cancelled" : "done", result: encoded, finishedAt: new Date() } });
    } catch (e) {
      log(`${job.kind} ${job.id} failed: ${(e as Error)?.message}`);
      await prisma.job
        .update({ where: { id: job.id }, data: { status: "failed", error: encodeJobError(e), finishedAt: new Date() } })
        .catch(() => {});
      if (job.kind === "project-task") {
        // A build that threw would otherwise leave the chat waiting on a reply that never comes.
        const last = await prisma.message.findFirst({ where: { projectId: job.projectId }, orderBy: { createdAt: "desc" }, select: { role: true } });
        if (last?.role === "USER") {
          await prisma.message
            .create({ data: { projectId: job.projectId, role: "ASSISTANT", type: "ERROR", content: `The build failed unexpectedly: ${(e as Error)?.message ?? e}` } })
            .catch(() => {});
        }
      }
    } finally {
      running.delete(job.id);
    }
  };

  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      ticks += 1;
      if (ticks === 1 || ticks % HEARTBEAT_EVERY === 0) {
        await heartbeat();
        if (running.size) {
          await prisma.job.updateMany({ where: { id: { in: [...running.keys()] } }, data: { heartbeatAt: new Date() } });
        }
      }

      // Stops requested by the web server: the in-process flag every runner already checks.
      if (running.size) {
        const toStop = await prisma.job.findMany({ where: { id: { in: [...running.keys()] }, stopRequested: true }, select: { id: true } });
        for (const { id } of toStop) {
          const r = running.get(id);
          if (r && !r.stopSent) {
            r.stopSent = true;
            requestCancel(r.projectId);
          }
        }
      }

      if (ticks === 1 || ticks % RECOVER_EVERY === 0) await recover();
      if (await separateWorkerAlive()) return;

      if (!operatorTick && (ticks === 1 || ticks % 2 === 0)) {
        operatorTick = runOperatorTick().catch((error) => {
          console.warn("[operator] Worker tick failed:", error instanceof Error ? error.message : error);
        }).finally(() => { operatorTick = undefined; });
      }

      let capacity = maxConcurrent - running.size;
      if (capacity <= 0) return;
      const taken = new Set(
        (await prisma.job.findMany({ where: { status: { in: ["running", "background"] } }, select: { projectId: true } })).map((j) => j.projectId),
      );
      const queued = await prisma.job.findMany({ where: { status: "queued" }, orderBy: { createdAt: "asc" }, take: 25 });
      for (const job of queued) {
        if (capacity <= 0) break;
        if (taken.has(job.projectId)) continue;
        const claimed = await prisma.job.updateMany({
          where: { id: job.id, status: "queued" },
          data: { status: "running", workerId, startedAt: new Date(), heartbeatAt: new Date(), attempts: { increment: 1 } },
        });
        if (!claimed.count) continue;
        taken.add(job.projectId);
        capacity -= 1;
        log(`running ${job.kind} for ${job.projectId}`);
        void execute(job);
      }
    } catch (e) {
      // A locked database or a dropped connection: the next tick tries again.
      console.warn(`[worker ${opts.mode}] tick failed:`, (e as Error)?.message);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => void tick(), TICK_MS);
  // Inside the web server it must not hold the process open; on its own, it is what does.
  if (opts.mode === "inline") timer.unref?.();
  void tick();
  log(`started (${workerId}, up to ${maxConcurrent} jobs at once)`);

  const handle: ConsumerHandle = {
    workerId,
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await operatorTick;
      await prisma.workerHeartbeat.delete({ where: { id: workerId } }).catch(() => {});
    },
  };
  g.__pixeConsumer = handle;
  return handle;
}
