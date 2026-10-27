import { AsyncLocalStorage } from "node:async_hooks";

import prisma from "./db";

/**
 * Which project the current async call belongs to.
 *
 * The throttle wraps global fetch, so it sees every provider call but has no
 * argument telling it whose run it is. AsyncLocalStorage carries that through
 * the await chain, which matters because two runs can be in flight at once -
 * a module-level "current project" would report one run's retries against the
 * other.
 */
const store = new AsyncLocalStorage<{ projectId: string; runId?: string | null }>();

export function withRunContext<T>(projectId: string, fn: () => Promise<T>, runId?: string | null) {
  return store.run({ projectId, runId }, fn);
}

export function currentProjectId(): string | undefined {
  return store.getStore()?.projectId;
}

/** The persisted Run this call belongs to, for recording its stages. */
export function currentRunId(): string | null {
  return store.getStore()?.runId ?? null;
}

/**
 * Append to the activity feed from anywhere inside a run.
 *
 * Best effort: a feed entry is never worth failing a build over, and this is
 * called from a fetch wrapper where throwing would look like a network error.
 */
export async function noteActivity(
  phase: string,
  label: string,
  detail?: string,
): Promise<void> {
  const projectId = currentProjectId();
  if (!projectId) return;

  try {
    await prisma.activityEvent.create({
      data: { projectId, phase, label, detail: detail ?? null },
    });
  } catch (e) {
    /*
     * Never fatal - a progress note is not worth failing a build over - but not
     * silent either. Swallowing this hid a stale Prisma client for a whole
     * debugging session: the column existed in the schema and in a fresh
     * process, while the long-running dev server still held a client generated
     * before it, so every write here threw and nothing said so.
     */
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}

/**
 * Record a file the agent has just written, so the Files tab can show it while
 * the run is still going. A Fragment is only created when the run finishes, so
 * without this there is nothing to show for the minutes a build takes.
 */
export async function recordLiveFile(
  projectId: string,
  path: string,
  content: string,
): Promise<void> {
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { liveFiles: true },
    });

    let files: Record<string, string> = {};
    if (project?.liveFiles) {
      try {
        files = JSON.parse(project.liveFiles) as Record<string, string>;
      } catch {
        files = {};
      }
    }

    files[path] = content;

    await prisma.project.update({
      where: { id: projectId },
      data: { liveFiles: JSON.stringify(files) },
    });
  } catch (e) {
    /*
     * Never fatal - a progress note is not worth failing a build over - but not
     * silent either. Swallowing this hid a stale Prisma client for a whole
     * debugging session: the column existed in the schema and in a fresh
     * process, while the long-running dev server still held a client generated
     * before it, so every write here threw and nothing said so.
     */
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}

/**
 * Files a previous run left behind, so a resumed run can pick them up rather
 * than starting from an empty sandbox record.
 */
export async function readLiveFiles(
  projectId: string,
): Promise<Record<string, string>> {
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { liveFiles: true },
    });
    if (!project?.liveFiles) return {};
    return JSON.parse(project.liveFiles) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Records where this run's sandbox is served, for the live preview. */
export async function recordSandboxUrl(
  projectId: string,
  url: string,
): Promise<void> {
  try {
    await prisma.project.update({
      where: { id: projectId },
      data: { liveSandboxUrl: url },
    });
  } catch (e) {
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}

/** Resets the turn counter without touching the files. */
export async function clearProgress(projectId: string): Promise<void> {
  try {
    await prisma.project.update({
      where: { id: projectId },
      data: { liveProgress: null },
    });
  } catch (e) {
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}

/** Clears everything a previous run left behind. */
export async function clearLiveFiles(projectId: string): Promise<void> {
  try {
    await prisma.project.update({
      where: { id: projectId },
      data: { liveFiles: null, liveProgress: null, liveSandboxUrl: null },
    });
  } catch (e) {
    /*
     * Never fatal - a progress note is not worth failing a build over - but not
     * silent either. Swallowing this hid a stale Prisma client for a whole
     * debugging session: the column existed in the schema and in a fresh
     * process, while the long-running dev server still held a client generated
     * before it, so every write here threw and nothing said so.
     */
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}

export interface LiveProgress {
  /** Turns completed so far. */
  turn: number;
  /** The loop's ceiling, which is the worst case rather than the expectation. */
  max: number;
  /** Epoch ms, so elapsed time can be measured against real turns. */
  startedAt: number;
}

/**
 * Records that the agent has begun another turn.
 *
 * The turn count is the only honest measure of progress the loop has - it knows
 * its ceiling but not how many turns this particular job needs, since the agent
 * stops as soon as it is finished. Timing is taken from the first turn so an
 * estimate reflects how fast this model actually is, rather than a guess.
 */
export async function recordProgress(
  projectId: string,
  turn: number,
  max: number,
): Promise<void> {
  try {
    const existing = await prisma.project.findUnique({
      where: { id: projectId },
      select: { liveProgress: true },
    });

    let startedAt = Date.now();
    if (existing?.liveProgress) {
      try {
        const prev = JSON.parse(existing.liveProgress) as LiveProgress;
        if (prev.startedAt) startedAt = prev.startedAt;
      } catch {
        // keep the fresh timestamp
      }
    }

    const next: LiveProgress = { turn, max, startedAt };
    await prisma.project.update({
      where: { id: projectId },
      data: { liveProgress: JSON.stringify(next) },
    });
  } catch (e) {
    /*
     * Never fatal - a progress note is not worth failing a build over - but not
     * silent either. Swallowing this hid a stale Prisma client for a whole
     * debugging session: the column existed in the schema and in a fresh
     * process, while the long-running dev server still held a client generated
     * before it, so every write here threw and nothing said so.
     */
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}

/**
 * Stop requests for runs in progress.
 *
 * A run is an in-process async loop, not a job anyone can signal, so
 * cancellation is cooperative: the router checks this between turns and ends
 * the network cleanly instead of being killed mid-tool-call, which would leave
 * a half-written file or a half-staged index behind.
 *
 * Held in memory rather than the database because the flag only means anything
 * to the process actually running the loop - and if that process restarts, the
 * run is gone anyway. Stashed on globalThis so a dev-server hot reload does not
 * lose a pending request.
 */
const cancelStore = globalThis as unknown as { __pixeCancelled?: Set<string> };
cancelStore.__pixeCancelled ??= new Set<string>();

/** Ask the run for this project to stop at its next turn boundary. */
export function requestCancel(projectId: string): void {
  cancelStore.__pixeCancelled!.add(projectId);
}

export function isCancelled(projectId: string): boolean {
  return cancelStore.__pixeCancelled!.has(projectId);
}

/** Clear the flag, so a new run is not cancelled by a stale request. */
export function clearCancel(projectId: string): void {
  cancelStore.__pixeCancelled!.delete(projectId);
}

/**
 * Which projects have a run in this process.
 *
 * A run lives in memory, so when the server restarts every run dies with it -
 * but liveProgress stays in the database, and the UI goes on showing a spinner
 * and a turn counter for work that stopped existing. Anything marked as
 * running that this process does not know about is by definition stale.
 */
const activeStore = globalThis as unknown as { __pixeActive?: Set<string> };
activeStore.__pixeActive ??= new Set<string>();

export function markRunActive(projectId: string): void {
  activeStore.__pixeActive!.add(projectId);
}

export function markRunFinished(projectId: string): void {
  activeStore.__pixeActive!.delete(projectId);
}

export function isRunActive(projectId: string): boolean {
  return activeStore.__pixeActive!.has(projectId);
}

/**
 * Record several files at once - the backend builder writes a dozen in one go,
 * and one read-modify-write per file would be a dozen racing updates.
 */
export async function recordLiveFiles(
  projectId: string,
  written: Record<string, string>,
): Promise<void> {
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { liveFiles: true },
    });
    let files: Record<string, string> = {};
    try {
      files = project?.liveFiles ? (JSON.parse(project.liveFiles) as Record<string, string>) : {};
    } catch {
      files = {};
    }
    await prisma.project.update({
      where: { id: projectId },
      data: { liveFiles: JSON.stringify({ ...files, ...written }) },
    });
  } catch (e) {
    console.warn("[run-context] write failed:", (e as Error)?.message);
  }
}
