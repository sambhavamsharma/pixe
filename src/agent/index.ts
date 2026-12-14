import prisma from "@/lib/db";
import {
  isKeyFailure,
  keyLabel,
  markKeyFailed,
  markKeyOk,
} from "@/lib/key-pool";
import { keyHealth } from "@/lib/key-health";
import { installCooldownSharing } from "@/lib/key-cooldowns";
import { withOverride } from "@/lib/run-settings";
import { assessForMode, explainAssessments, localOnlyViolation } from "@/lib/model-policy";
import { resolveProviderConfig } from "@/lib/providers";
import { installProviderThrottle } from "@/lib/provider-throttle";
import { finishRun, startRun, type RunStatus } from "@/lib/run-records";
import {
  clearCancel,
  clearProgress,
  isCancelled,
  markRunActive,
  markRunFinished,
  withRunContext,
  type ProviderOverride,
} from "@/lib/run-context";
import { noteAgent } from "@/lib/call-trace";
import type { ChatIntent } from "@/lib/chat-intent";
import { recordRunLessons } from "@/lib/lessons";
import { noteContextWindow } from "./harness";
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
  /**
   * This message only, on a provider the user picked for it - the local-model
   * fallback. Settings are not touched; the next message uses them as before.
   */
  providerOverride?: ProviderOverride;
  /** Chat only: which team answers (src/lib/chat-intent.ts). */
  intent?: ChatIntent;
  /** Website Operator jobs reserve their approved revision atomically before a run starts. */
  prepareWebsiteRun?: () => Promise<{ runId: string; project: { mode: string; userId: string }; value: string }>;
  operatorJobId?: string;
}) {
  const prepared = input.prepareWebsiteRun ? await input.prepareWebsiteRun() : null;
  // Pace provider calls and retry rate limits before any model runs.
  installProviderThrottle();
  // Record key cooldowns where the Settings page - another process - can see them.
  installCooldownSharing();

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
  if (!prepared) clearCancel(input.projectId);
  markRunActive(input.projectId);

  const project = prepared?.project ?? await prisma.project.findUnique({
    where: { id: input.projectId },
    select: { mode: true, userId: true },
  });

  const runner =
    project?.mode === "website"
      ? runWebsiteTask
      : project?.mode === "repo"
        ? runAgentTask
        : runChatTask;

  const settings = withOverride(
    project ? await prisma.settings.findUnique({ where: { userId: project.userId } }) : null,
    input.providerOverride,
  );
  const resolved = resolveProviderConfig(settings, process.env);
  if (input.providerOverride) {
    await prisma.activityEvent
      .create({
        data: {
          projectId: input.projectId,
          phase: "setup",
          label: `Running on ${input.providerOverride.model} (local)`,
          detail: "For this message only - your Settings are unchanged",
        },
      })
      .catch(() => {});
  }
  const { apiKeys } = resolved;

  const maxAttempts = Math.max(1, apiKeys.length);
  let lastResult: unknown;

  // A persisted record of this run, so a restart that kills it is reported as
  // an interruption rather than left spinning (see src/lib/run-records.ts).
  const mode = project?.mode ?? "chat";
  const { runId } = prepared ?? await startRun(input.projectId, mode);
  let runStatus: RunStatus = "completed";
  let runError: string | undefined;

  /** Ends the run before any model is called, with one clear message. */
  const refuse = async (content: string, reason: string) => {
    await prisma.message.create({
      data: { projectId: input.projectId, role: "ASSISTANT", type: "ERROR", content },
    });
    await prisma.activityEvent
      .create({ data: { projectId: input.projectId, phase: "done", label: "Not started", detail: reason } })
      .catch(() => {});
    runStatus = "failed";
    runError = content;
    return { ok: false, reason };
  };

  try {
  /*
   * Local-only mode refuses a cloud provider outright. It never falls back to
   * a local model instead: the user chose this provider, and quietly changing
   * it is as wrong as quietly sending their project somewhere.
   */
  const localOnly = localOnlyViolation(Boolean(settings?.localOnly), resolved);
  if (localOnly) return await refuse(localOnly, "local-only");


  /*
   * Can the configured models do this at all? One cheap request per model
   * instead of forty turns of a model that was never going to manage - an
   * Ollama model that is not installed, served at a 4096-token context, or
   * unable to call tools. Only a definitive answer from the provider stops the
   * run; an unreachable catalogue or an unknown provider does not.
   */
  const assessments = await assessForMode(resolved, mode).catch(() => []);
  const blocking = assessments.filter((a) => !a.ok && a.definitive);
  // The smallest window any role is served with bounds the history (src/agent/harness.ts).
  const windows = assessments.map((a) => a.contextWindow).filter((n): n is number => typeof n === "number" && n > 0);
  noteContextWindow(
    input.projectId,
    windows.length ? Math.min(...windows) : resolved.provider === "ollama" ? Number(process.env.OLLAMA_CONTEXT_LENGTH ?? 8192) : null,
  );
  if (blocking.length) {
    return await refuse(
      `The configured model cannot run this ${mode === "chat" ? "conversation" : "build"} yet:\n\n` +
        explainAssessments(blocking),
      "capability",
    );
  }

  /*
   * A key the provider rejects fails every request; finding that out forty
   * turns in wasted them all and said only "The model provider failed". One
   * metadata request now says so first. After the capability check, which
   * already explains a local server that is down or a model not installed,
   * with the command that fixes it; and never for a provider that merely
   * could not be reached, which may be a blip.
   */
  if (resolved.provider !== "ollama") {
    const health = await keyHealth(resolved).catch(() => null);
    if (health && (health.status === "rejected" || health.status === "no-key")) {
      return await refuse(health.message, "key");
    }
  }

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
    const run = runner as (i: typeof input & { previewOnly?: boolean }) => Promise<unknown>;
    const request = prepared ? { ...input, value: prepared.value, previewOnly: true } : input;
    lastResult = await withRunContext(input.projectId, () => run(request), runId, input.providerOverride);

    if (!isProviderRejection(lastResult)) {
      if (apiKey) markKeyOk(apiKey);
      const r = lastResult as RunnerResult | undefined;
      if (r?.ok === false) {
        runStatus = r.reason === "cancelled" ? "cancelled" : "failed";
        runError = r.reason;
      }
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

  if (isCancelled(input.projectId)) {
    runStatus = "cancelled";
  } else {
    runStatus = "failed";
    runError = (lastResult as RunnerResult | undefined)?.status ?? "provider rejected every key";
  }
  return lastResult;
  } catch (e) {
    runStatus = "failed";
    runError = (e as Error)?.message ?? String(e);
    throw e;
  } finally {
    // However this ended - finished, failed, stopped, threw - it is no longer
    // running, and the UI must stop showing a spinner for it.
    markRunFinished(input.projectId);
    noteAgent(input.projectId, null);
    await finishRun(runId, runStatus, runError);
    /*
     * What this run's trace shows about the model and the harness, kept for
     * the next run (src/lib/lessons.ts). Derived by code from the trace with
     * fixed sentences - never text a model wrote.
     */
    if (project && mode !== "chat") {
      await recordRunLessons({ userId: project.userId, projectId: input.projectId, runId, model: resolved.codingModel }).catch((e) =>
        console.warn("[lessons] not recorded:", (e as Error)?.message),
      );
    }
  }
}

export { runAgentTask, runChatTask, runWebsiteTask };
