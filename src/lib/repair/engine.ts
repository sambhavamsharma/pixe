import type { AppSpec } from "@/lib/app-spec/schema";
import {
  applyPlan,
  createCheckpoint,
  currentGeneration,
  diffManifests,
  manifestOf,
  planRollback,
  readWorkspaceFiles,
  type SnapshotSandbox,
} from "@/lib/checkpoints";
import { finishRepairAttempt, startRepairAttempt } from "@/lib/quality-store";
import { buildReport, compareChecks, mergeChecks } from "@/lib/verification/aggregate";
import type { Finding, RepairAttemptSummary, RepairOutcome, VerificationReport } from "@/lib/verification/types";

import { applyDeterministicFixes } from "./deterministic";
import {
  DEFAULT_BUDGET,
  planNextAttempt,
  importLookupDirs,
  recheckIds,
  repairInstructions,
  shouldStop,
  type LoopState,
  type RepairBudget,
  type StopReason,
} from "./policy";

/**
 * The bounded fix-and-verify loop.
 *
 * Each attempt: snapshot the workspace, apply a fix (deterministic, or the
 * repair agent working from the recorded evidence), re-run what was failing
 * plus a regression guard, and keep the change only if verification got
 * strictly better without breaking anything that worked. Otherwise the files
 * the attempt touched are put back exactly as they were - and only those
 * files, and only if nothing else has changed them in the meantime.
 *
 * The loop never asks a model whether it is finished. It stops on rules:
 * verified, nothing left it can act on, out of attempts, out of time, two
 * attempts in a row that achieved nothing, cancelled, or a rollback that
 * could not be done safely.
 */

export interface AgentRepairResult {
  /** Why the attempt could not run, when it could not. */
  error?: string;
  /** The model cannot do this kind of task at all - stop asking it. */
  capabilityError?: boolean;
}

export interface RepairEngineDeps {
  projectId: string;
  /** The workspace generation this loop owns; a newer one means hands off. */
  generation: number;
  sandbox: SnapshotSandbox;
  /** Re-verifies; `targeted` with the check ids that need re-running. */
  verify: (mode: "targeted" | "full", only?: string[]) => Promise<VerificationReport>;
  /** The repair agent, when a usable model is configured. */
  agentRepair?: (instructions: string) => Promise<AgentRepairResult>;
  appSpec?: AppSpec | null;
  qualityRunId: string | null;
  budget?: Partial<RepairBudget>;
  isCancelled?: () => boolean;
  log?: (label: string, detail?: string) => Promise<void>;
  /** Keep Project.liveFiles in step with what a rollback restored. */
  syncLiveFiles?: (written: Record<string, string>, deleted: string[]) => Promise<void>;
  /** Record files an applied attempt changed, so the next run carries them. */
  recordChanged?: (files: Record<string, string>, deleted: string[]) => Promise<void>;
}

export interface RepairEngineResult {
  /** Verification of the state the loop left behind. */
  report: VerificationReport;
  attempts: RepairAttemptSummary[];
  stopReason: StopReason;
  /** Whether any attempt was kept - if so the caller should re-run the full suite. */
  changed: boolean;
}

/** Listings of the directories the findings point into, for the agent's instructions. */
async function workspaceContext(sandbox: SnapshotSandbox, targets: Finding[]): Promise<string[]> {
  const out: string[] = [];
  for (const dir of importLookupDirs(targets)) {
    try {
      // dir is validated to plain path characters by importLookupDirs.
      const r = await sandbox.commands.run(`cd /home/user && if [ -d '${dir}' ]; then ls -1 '${dir}'; else echo '<missing>'; fi`);
      const files = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
      if (files[0] === "<missing>") out.push(`${dir}/ does not exist`);
      else out.push(files.length ? `Files in ${dir}/: ${files.slice(0, 80).join(", ")}` : `${dir}/ is empty`);
    } catch {
      // Context is a help, not a requirement.
    }
  }
  return out;
}

export async function runRepairLoop(initial: VerificationReport, deps: RepairEngineDeps): Promise<RepairEngineResult> {
  const budget: RepairBudget = { ...DEFAULT_BUDGET, ...deps.budget };
  const log = async (label: string, detail?: string) => {
    try {
      await deps.log?.(label, detail);
    } catch {
      // Progress notes never fail the loop.
    }
  };

  let report = initial;
  const attempts: RepairAttemptSummary[] = [];
  const tried = new Set<string>();
  const state: LoopState = {
    attempts: 0,
    fruitless: 0,
    startedAt: Date.now(),
    cancelled: false,
    conflict: false,
    agentUnavailable: !deps.agentRepair,
  };
  let changed = false;
  let stopReason: StopReason = "nothing-actionable";

  for (;;) {
    state.cancelled = deps.isCancelled?.() ?? false;
    const stop = shouldStop(state, report, budget);
    if (stop) {
      stopReason = stop;
      break;
    }
    const plan = planNextAttempt(report, { budget, tried, agentAvailable: !state.agentUnavailable });
    if (!plan) {
      stopReason = "nothing-actionable";
      break;
    }

    // Hands off if a newer run has started writing to this workspace.
    if ((await currentGeneration(deps.projectId)) !== deps.generation) {
      state.conflict = true;
      stopReason = "conflict";
      await log("Stopped repairing", "a newer run started on this project");
      break;
    }

    // No snapshot, no repair: without a way back, nothing is touched.
    let before: Record<string, string>;
    try {
      before = await readWorkspaceFiles(deps.sandbox);
    } catch (e) {
      state.conflict = true;
      stopReason = "conflict";
      await log("Stopped repairing", `could not snapshot the workspace first: ${(e as Error).message}`);
      break;
    }

    state.attempts += 1;
    const n = state.attempts;
    const attemptStarted = Date.now();
    const beforeBlocking = report.summary.blocking;
    const beforeManifest = manifestOf(before);
    const cpBefore = await createCheckpoint({
      projectId: deps.projectId,
      kind: "pre-repair",
      label: `Before repair attempt ${n}`,
      files: before,
      generation: deps.generation,
      runId: deps.qualityRunId,
    }).catch(() => null);

    const instructions =
      plan.strategy === "agent"
        ? repairInstructions(plan.targets, n, await workspaceContext(deps.sandbox, plan.targets))
        : `Deterministic fixes for: ${plan.targets.map((t) => t.message).join("; ")}`;
    const attemptId = await startRepairAttempt({
      qualityRunId: deps.qualityRunId,
      attempt: n,
      strategy: plan.strategy,
      targets: plan.targets,
      plan: instructions,
      beforeBlocking,
      checkpointBeforeId: cpBefore?.id,
    });
    await log(
      `Repair attempt ${n}: ${plan.strategy === "agent" ? "asking the repair agent" : "applying a known fix"}`,
      plan.targets.map((t) => t.message).slice(0, 3).join("; "),
    );

    let attemptError: string | undefined;
    let reportedChanged: string[] = [];
    if (plan.strategy === "deterministic") {
      for (const t of plan.targets) tried.add(`det:${t.key}`);
      const r = await applyDeterministicFixes(deps.sandbox, plan.targets, { appSpec: deps.appSpec });
      reportedChanged = r.changed;
      if (r.notes.length) await log("Known fix applied", r.notes.join("; "));
    } else {
      try {
        const r = await deps.agentRepair!(instructions);
        attemptError = r.error;
        if (r.capabilityError) state.agentUnavailable = true;
      } catch (e) {
        attemptError = (e as Error)?.message ?? String(e);
      }
    }

    let after: Record<string, string>;
    try {
      after = await readWorkspaceFiles(deps.sandbox);
    } catch (e) {
      // What the attempt changed cannot be known, so nothing is undone by guesswork.
      const why = `Could not snapshot the workspace after the attempt (${(e as Error).message}); nothing was rolled back - the state before it is kept as a checkpoint`;
      state.conflict = true;
      await finishRepairAttempt(attemptId, { outcome: "conflict", filesChanged: reportedChanged, rollbackReason: why });
      attempts.push({ attempt: n, strategy: plan.strategy, targets: plan.targets.map((t) => t.key), outcome: "conflict", filesChanged: reportedChanged, beforeBlocking, rollbackReason: why, durationMs: Date.now() - attemptStarted });
      await log("Stopped repairing", why);
      continue;
    }
    const afterManifest = manifestOf(after);
    const diff = diffManifests(beforeManifest, afterManifest);
    const touched = [...new Set([...diff.added, ...diff.modified, ...diff.removed, ...reportedChanged])];

    const finish = async (outcome: RepairOutcome, extra: { afterBlocking?: number; rollbackReason?: string; checkpointAfterId?: string | null } = {}) => {
      await finishRepairAttempt(attemptId, { outcome, filesChanged: touched, ...extra });
      attempts.push({
        attempt: n,
        strategy: plan.strategy,
        targets: plan.targets.map((t) => t.key),
        outcome,
        filesChanged: touched,
        beforeBlocking,
        afterBlocking: extra.afterBlocking,
        rollbackReason: extra.rollbackReason,
        durationMs: Date.now() - attemptStarted,
      });
    };

    if (!touched.length) {
      state.fruitless += 1;
      await finish(attemptError ? "error" : "no-change", { rollbackReason: attemptError });
      await log(attemptError ? "Repair attempt could not run" : "Repair attempt changed nothing", attemptError);
      continue;
    }

    // Re-check what was failing, plus the regression guard the targeted mode always runs.
    const rerun = await deps.verify("targeted", recheckIds(plan.targets));
    const merged = buildReport({
      runId: report.runId,
      projectId: report.projectId,
      mode: report.mode,
      startedAt: new Date(report.startedAt),
      checks: mergeChecks(report.checks, rerun.checks),
    });
    const cmp = compareChecks(report.checks, merged.checks);

    if (cmp.improved) {
      report = merged;
      state.fruitless = 0;
      changed = true;
      const cpAfter = await createCheckpoint({
        projectId: deps.projectId,
        kind: "post-repair",
        label: `After repair attempt ${n}`,
        files: after,
        generation: deps.generation,
        runId: deps.qualityRunId,
      }).catch(() => null);
      const changedFiles = Object.fromEntries(touched.filter((p) => p in after).map((p) => [p, after[p]]));
      await deps.recordChanged?.(changedFiles, touched.filter((p) => !(p in after) && p in before)).catch(() => {});
      await finish("applied", { afterBlocking: merged.summary.blocking, checkpointAfterId: cpAfter?.id });
      await log(
        `Repair attempt ${n} kept`,
        `fixed ${cmp.fixed.length ? cmp.fixed.join(", ") : "part of the problem"}; ${merged.summary.blocking} blocking issue(s) left`,
      );
      continue;
    }

    // Not better: put back exactly what this attempt changed.
    const reason = cmp.regressed
      ? `It broke ${cmp.introduced.join(", ")}`
      : attemptError
        ? `The attempt failed part-way: ${attemptError}`
        : "It did not improve verification";

    if ((await currentGeneration(deps.projectId)) !== deps.generation) {
      state.conflict = true;
      await finish("conflict", { afterBlocking: merged.summary.blocking, rollbackReason: `${reason}; not rolled back because a newer run started` });
      await log("Could not roll back safely", "a newer run started on this project");
      continue;
    }

    let current: Record<string, string>;
    try {
      current = manifestOf(await readWorkspaceFiles(deps.sandbox));
    } catch (e) {
      state.conflict = true;
      await finish("conflict", { afterBlocking: merged.summary.blocking, rollbackReason: `${reason}; not rolled back: ${(e as Error).message}` });
      await log("Could not roll back safely", (e as Error).message);
      continue;
    }
    const afterAttempt: Record<string, string | null> = {};
    for (const p of touched) afterAttempt[p] = afterManifest[p] ?? null;
    const rollback = planRollback({ before: beforeManifest, touched: touched.filter((p) => p in beforeManifest || p in afterManifest), afterAttempt, current });

    if (rollback.conflicts.length) {
      state.conflict = true;
      await finish("conflict", { afterBlocking: merged.summary.blocking, rollbackReason: `${reason}; rollback refused: ${rollback.conflicts.join("; ")}` });
      await log("Could not roll back safely", rollback.conflicts.join("; "));
      continue;
    }

    const applied = await applyPlan(deps.sandbox, rollback);
    await deps.syncLiveFiles?.(applied.written, applied.deleted).catch(() => {});
    state.fruitless += 1;
    await finish("reverted", { afterBlocking: merged.summary.blocking, rollbackReason: reason });
    await log(`Repair attempt ${n} reverted`, reason);
  }

  return { report: { ...report, repairAttempts: attempts }, attempts, stopReason, changed };
}
