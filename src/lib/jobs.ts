import prisma from "./db";

/**
 * The job queue between the web server and the worker process (src/worker/).
 *
 * Builds used to run as promises inside the web server. Anything that
 * restarted it - a code reload in development, a crash, an update - killed
 * every build in flight, and a restart could only detect that afterwards and
 * say "interrupted". Now the web server writes a Job row and returns; the
 * worker picks it up, runs it, and reports through the row. The web server
 * can restart freely, and a worker that restarts picks interrupted builds back
 * up (src/worker/consumer.ts).
 *
 * The row is also the one source of truth for "is this project busy", which
 * used to be an in-memory set only the process running the build could read.
 */

export type JobKind =
  | "project-task"
  | "operator-website"
  | "quality"
  | "verify-after-edit"
  | "edit-text"
  | "edit-image"
  | "undo"
  | "restore"
  | "restore-preview";

/** Statuses a project is busy in. */
export const ACTIVE_STATUSES = ["queued", "running", "background"] as const;

/** A worker that has not written its heartbeat for this long is gone. */
export const WORKER_STALE_MS = 20_000;

/** An error the web server can show as-is: a TRPC code and the message for the person. */
export class JobError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "CONFLICT" | "PRECONDITION_FAILED" | "BAD_REQUEST" | "INTERNAL_SERVER_ERROR" = "INTERNAL_SERVER_ERROR",
  ) {
    super(message);
    this.name = "JobError";
  }
}

export function encodeJobError(e: unknown): string {
  const err = e as { message?: string; code?: string };
  return JSON.stringify({ message: err?.message ?? String(e), code: e instanceof JobError ? e.code : err?.code ?? "INTERNAL_SERVER_ERROR" });
}

export function decodeJobError(raw: string | null): JobError {
  try {
    const parsed = JSON.parse(raw ?? "") as { message?: string; code?: JobError["code"] };
    return new JobError(parsed.message ?? "The job failed.", parsed.code ?? "INTERNAL_SERVER_ERROR");
  } catch {
    return new JobError(raw || "The job failed.");
  }
}

export async function enqueueJob(projectId: string, kind: JobKind, payload: unknown = {}) {
  return prisma.job.create({ data: { projectId, kind, payload: JSON.stringify(payload ?? {}) } });
}

/** The live worker, if any. */
export async function liveWorker() {
  const row = await prisma.workerHeartbeat.findFirst({ orderBy: { heartbeatAt: "desc" } });
  if (!row || Date.now() - row.heartbeatAt.getTime() > WORKER_STALE_MS) return null;
  return row;
}

export interface ProjectActivity {
  busy: boolean;
  /** Only the full checks after a shown result are running: a new message or edit may take over. */
  claimable: boolean;
  /** Something is already waiting its turn. */
  queued: boolean;
  /** No worker has picked it up recently - it will resume when one starts. */
  waitingForWorker: boolean;
  jobId: string | null;
  kind: string | null;
}

/** What a project is doing, from the queue. */
export async function projectActivity(projectId: string): Promise<ProjectActivity> {
  const jobs = await prisma.job.findMany({
    where: { projectId, status: { in: [...ACTIVE_STATUSES] } },
    orderBy: { createdAt: "asc" },
    select: { id: true, kind: true, status: true },
  });
  if (!jobs.length) {
    return { busy: false, claimable: false, queued: false, waitingForWorker: false, jobId: null, kind: null };
  }
  const current = jobs.find((j) => j.status !== "queued") ?? jobs[0];
  const queued = jobs.some((j) => j.status === "queued");
  const worker = await liveWorker();
  return {
    busy: true,
    claimable: current.status === "background" && !queued,
    queued,
    waitingForWorker: !worker,
    jobId: current.id,
    kind: current.kind,
  };
}

export async function isProjectBusy(projectId: string): Promise<boolean> {
  return (await projectActivity(projectId)).busy;
}

/** Every busy project, for the dock and the status page. */
export async function busyProjects(): Promise<Map<string, { background: boolean; kind: string; status: string }>> {
  const jobs = await prisma.job.findMany({
    where: { status: { in: [...ACTIVE_STATUSES] } },
    orderBy: { createdAt: "asc" },
    select: { projectId: true, kind: true, status: true },
  });
  const out = new Map<string, { background: boolean; kind: string; status: string }>();
  for (const j of jobs) {
    const prev = out.get(j.projectId);
    // The one actually running describes the project; a queued one only waits.
    if (!prev || prev.status === "queued") out.set(j.projectId, { background: j.status === "background", kind: j.kind, status: j.status });
  }
  return out;
}

/**
 * Ask whatever is running on a project to stop. The worker sees it within a
 * second: a build ends at its next turn, checks at their next stage.
 */
export async function requestStop(projectId: string, opts: { onlyBackground?: boolean } = {}): Promise<number> {
  const r = await prisma.job.updateMany({
    where: { projectId, status: opts.onlyBackground ? "background" : { in: ["running", "background"] } },
    data: { stopRequested: true },
  });
  // A stop also covers anything that had not started yet, unless only the checks were meant.
  if (!opts.onlyBackground) {
    await prisma.job.updateMany({
      where: { projectId, status: "queued" },
      data: { status: "cancelled", finishedAt: new Date(), error: JSON.stringify({ message: "Stopped before it started", code: "CONFLICT" }) },
    });
  }
  return r.count;
}

/**
 * Take a project for new work: refuses while a build is running, stops the
 * background checks of an older version, and queues the job behind them.
 */
export async function takeProjectFor(projectId: string, kind: JobKind, payload: unknown, conflictMessage: string) {
  const activity = await projectActivity(projectId);
  if (activity.busy && !activity.claimable) throw new JobError(conflictMessage, "CONFLICT");
  if (activity.claimable) await requestStop(projectId, { onlyBackground: true });
  return enqueueJob(projectId, kind, payload);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for a job to finish and return its result, or throw what it failed with. */
export async function awaitJob<T>(jobId: string, timeoutMs = 10 * 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let delay = 150;
  for (;;) {
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { status: true, result: true, error: true } });
    if (!job) throw new JobError("The job disappeared.");
    if (job.status === "done" || job.status === "background") return (job.result ? JSON.parse(job.result) : null) as T;
    if (job.status === "failed" || job.status === "cancelled") throw decodeJobError(job.error);
    if (Date.now() > deadline) {
      throw new JobError(
        (await liveWorker()) ? "This is taking longer than expected - it is still running." : "The Pixe worker is not running, so nothing can be done right now. Start it with `npm run worker`, or run Pixe with start-pixe.bat.",
      );
    }
    await sleep(delay);
    delay = Math.min(1000, delay * 1.5);
  }
}

/** Queue a job and wait for its answer - for the edits and restores a request waits on. */
export async function runJob<T>(projectId: string, kind: JobKind, payload: unknown, conflictMessage: string, timeoutMs?: number): Promise<T> {
  const job = await takeProjectFor(projectId, kind, payload, conflictMessage);
  return awaitJob<T>(job.id, timeoutMs);
}
