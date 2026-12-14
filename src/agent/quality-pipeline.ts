import type { AppSpec } from "@/lib/app-spec/schema";
import { saveWebsiteVersion, syncLiveFilesAfterRestore, type SnapshotSandbox } from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { completeQualityRun, failQualityRun, setQualityStage, startQualityRun } from "@/lib/quality-store";
import { runRepairLoop, type AgentRepairResult } from "@/lib/repair/engine";
import { actionableFindings, type RepairBudget } from "@/lib/repair/policy";
import { buildReport } from "@/lib/verification/aggregate";
import type { VerifyTarget } from "@/lib/verification/context";
import { headline } from "@/lib/verification/format";
import { runVerification } from "@/lib/verification/run";
import type { CheckResult, VerificationReport } from "@/lib/verification/types";

/**
 * Verify, repair what can be repaired, verify again, and record it all.
 *
 * Runs at the end of every website build and when the user asks for it from
 * the project page. The full suite runs first; if it finds anything the repair
 * loop can act on, the loop gets a bounded number of attempts; if any attempt
 * was kept, the full suite runs once more, since a targeted re-check cannot
 * see collateral damage outside what it re-ran. The result is persisted as a
 * QualityRun, and the state it describes as a checkpoint - marked known-good
 * when it passed - so the user can always get back to it.
 */

export interface QualityPipelineArgs {
  projectId: string;
  trigger: "build" | "follow-up" | "manual" | "repair" | "export";
  generation: number;
  sandbox: SnapshotSandbox;
  /** A fresh target each time: the recorded files change as repairs land. */
  makeTarget: () => Promise<VerifyTarget>;
  /** The repair agent, when a usable model is configured and repair is wanted. */
  agentRepair?: (instructions: string) => Promise<AgentRepairResult>;
  repair: boolean;
  appSpec?: AppSpec | null;
  isCancelled?: () => boolean;
  log: (label: string, detail?: string) => Promise<void>;
  budget?: Partial<RepairBudget>;
  /** Results produced elsewhere in the run that belong in the report - the visual review's. */
  extraChecks?: CheckResult[];
}

export interface QualityPipelineResult {
  report: VerificationReport;
  qualityRunId: string | null;
  checkpointId: string | null;
}

const withExtra = (report: VerificationReport, extra: CheckResult[] = []) =>
  extra.length
    ? buildReport({
        runId: report.runId,
        projectId: report.projectId,
        mode: report.mode,
        startedAt: new Date(report.startedAt),
        checks: [...report.checks.filter((c) => !extra.some((e) => e.id === c.id)), ...extra],
        repairAttempts: report.repairAttempts,
      })
    : report;

export async function runQualityPipeline(args: QualityPipelineArgs): Promise<QualityPipelineResult> {
  const qualityRunId = await startQualityRun(args.projectId, args.trigger, args.generation);
  const onStage = async (label: string) => {
    await setQualityStage(qualityRunId, label);
    await args.log(label);
  };

  try {
    const initial = withExtra(
      await runVerification(await args.makeTarget(), { mode: "full", runId: qualityRunId ?? undefined, onStage, isCancelled: args.isCancelled }),
      args.extraChecks,
    );
    await args.log(headline(initial));

    let final = initial;
    if (args.repair && initial.outcome !== "verified" && actionableFindings(initial).length) {
      await setQualityStage(qualityRunId, "Repairing");
      const loop = await runRepairLoop(initial, {
        projectId: args.projectId,
        generation: args.generation,
        sandbox: args.sandbox,
        verify: async (mode, only) =>
          runVerification(await args.makeTarget(), { mode, only, runId: qualityRunId ?? undefined, onStage, isCancelled: args.isCancelled }),
        agentRepair: args.agentRepair,
        appSpec: args.appSpec,
        qualityRunId,
        budget: args.budget,
        isCancelled: args.isCancelled,
        log: args.log,
        syncLiveFiles: (written, deleted) => syncLiveFilesAfterRestore(args.projectId, written, deleted),
        recordChanged: (files, deleted) => syncLiveFilesAfterRestore(args.projectId, files, deleted),
      });
      await args.log(`Repair finished: ${loop.stopReason.replace(/-/g, " ")}`);

      if (loop.changed) {
        // The targeted re-checks cannot see what they did not re-run.
        await onStage("Re-running the full verification after repairs");
        final = withExtra(
          await runVerification(await args.makeTarget(), {
            mode: "full",
            runId: qualityRunId ?? undefined,
            onStage,
            repairAttempts: loop.attempts,
            isCancelled: args.isCancelled,
          }),
          args.extraChecks,
        );
      } else {
        // Every attempt was reverted or changed nothing: the files are as the
        // first verification saw them, so its result still stands.
        final = { ...initial, repairAttempts: loop.attempts };
      }
      await args.log(headline(final));
    }

    const recorded = await completeQualityRun(qualityRunId, final);

    // The state this report describes, kept so it can always be returned to.
    let checkpointId: string | null = null;
    try {
      const passing = recorded && (final.outcome === "verified" || final.outcome === "verified_with_warnings");
      const cp = await saveWebsiteVersion({
        projectId: args.projectId,
        kind: passing ? "known-good" : "build",
        label: `${passing ? "Verified" : "Unverified"} build (${final.outcome.replace(/_/g, " ")})`,
        sandbox: args.sandbox,
        generation: args.generation,
        runId: qualityRunId,
        isCancelled: args.isCancelled,
      });
      checkpointId = cp?.id ?? null;
      if (passing && cp && !args.isCancelled?.()) {
        await prisma.project.updateMany({ where: { id: args.projectId, generation: args.generation }, data: { knownGoodCheckpointId: cp.id } });
      }
    } catch (e) {
      console.warn("[quality] could not checkpoint the verified state:", (e as Error)?.message);
    }

    return { report: final, qualityRunId, checkpointId };
  } catch (e) {
    await failQualityRun(qualityRunId, (e as Error)?.message ?? String(e));
    throw e;
  }
}
