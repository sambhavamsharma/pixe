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
const store = new AsyncLocalStorage<{ projectId: string }>();

export function withRunContext<T>(projectId: string, fn: () => Promise<T>) {
  return store.run({ projectId }, fn);
}

export function currentProjectId(): string | undefined {
  return store.getStore()?.projectId;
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
  } catch {
    // ignored on purpose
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
  } catch {
    // ignored on purpose
  }
}

/** Clears the previous run's files so a new run does not inherit them. */
export async function clearLiveFiles(projectId: string): Promise<void> {
  try {
    await prisma.project.update({
      where: { id: projectId },
      data: { liveFiles: null },
    });
  } catch {
    // ignored on purpose
  }
}
