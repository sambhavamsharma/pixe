import prisma from "@/lib/db";
import {
  isKeyFailure,
  keyLabel,
  markKeyFailed,
  markKeyOk,
} from "@/lib/key-pool";
import { resolveProviderConfig } from "@/lib/providers";
import { installProviderThrottle } from "@/lib/provider-throttle";
import {
  clearCancel,
  clearProgress,
  isCancelled,
  markRunActive,
  markRunFinished,
  withRunContext,
} from "@/lib/run-context";
import { runAgentTask } from "./run-task";
import { runChatTask } from "./run-chat-task";
import { runWebsiteTask } from "./run-website-task";

/** What a runner reports back when the provider rejected the request. */
interface RunnerResult {
  ok?: boolean;
  reason?: string;
  status?: string;
}

const isProviderRejection = (result: unknown): result is RunnerResult => {
  const r = result as RunnerResult | undefined;
  return Boolean(r && r.ok === false && isKeyFailure(r.status));
};

/**
 * Dispatch a task to the pipeline for the project's mode.
 *
 *   "chat"    — a plain conversation; no tools, no sandbox.
 *   "website" — build a new Next.js app in a sandbox, producing a live preview.
 *   "repo"    — change an existing Git repository, producing a branch and a diff.
 *
 * When several API keys are configured and the provider rejects one (rate
 * limited, out of credits, revoked), that key is rested and the task is retried
 * on the next key. Attempts are capped at the number of keys, so a provider
 * that is down for every key fails once rather than looping.
 */
export async function runProjectTask(input: {
  projectId: string;
  value: string;
}) {
  // Pace provider calls and retry rate limits before any model runs.
  installProviderThrottle();

  /*
   * Deliberately NOT clearing the previous run's files.
   *
   * A run that dies on a rate limit has usually written real work first, and
   * the sandbox still holds it. Wiping the record would both empty the Files
   * tab the moment you retry and leave the agent rebuilding from nothing.
   * Progress is reset, since turn counts do not carry over.
   */
  await clearProgress(input.projectId);
  // A stop request from a previous run must not cancel this one.
  clearCancel(input.projectId);
  markRunActive(input.projectId);

  const project = await prisma.project.findUnique({
    where: { id: input.projectId },
    select: { mode: true, userId: true },
  });

  const runner =
    project?.mode === "website"
      ? runWebsiteTask
      : project?.mode === "repo"
        ? runAgentTask
        : runChatTask;

  const settings = project
    ? await prisma.settings.findUnique({ where: { userId: project.userId } })
    : null;
  const { apiKeys } = resolveProviderConfig(settings, process.env);

  const maxAttempts = Math.max(1, apiKeys.length);
  let lastResult: unknown;

  try {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Stopped between key retries, which is where a rate-limited run spends
    // most of its time and where the button is most likely to be pressed.
    if (isCancelled(input.projectId)) break;
    // Re-resolve each time so the pool hands us a key that is not resting.
    const { apiKey } = resolveProviderConfig(settings, process.env);

    // Each attempt writes its own failure message; clear the previous one so
    // the user is left with a single, final explanation.
    if (attempt > 0) {
      await prisma.message.deleteMany({
        where: { projectId: input.projectId, role: "ASSISTANT", type: "ERROR" },
      });
    }

    // Tags every provider call made inside, so the throttle can report a
    // retry against the right project. The runners return different shapes, so
    // the union is collapsed here - the caller treats it as unknown anyway.
    const run = runner as (i: typeof input) => Promise<unknown>;
    lastResult = await withRunContext(input.projectId, () => run(input));

    if (!isProviderRejection(lastResult)) {
      if (apiKey) markKeyOk(apiKey);
      return lastResult;
    }

    const status = (lastResult as RunnerResult).status;
    if (apiKey) {
      markKeyFailed(apiKey, status);
      console.warn(
        `[keys] ${keyLabel(apiKey)} rejected (${status}); ` +
          (attempt + 1 < maxAttempts ? "trying the next key" : "no keys left")
      );
    }
  }

  return lastResult;
  } finally {
    // However this ended - finished, failed, stopped, threw - it is no longer
    // running, and the UI must stop showing a spinner for it.
    markRunFinished(input.projectId);
  }
}

export { runAgentTask, runChatTask, runWebsiteTask };
