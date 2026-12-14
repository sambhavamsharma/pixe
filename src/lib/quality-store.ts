import prisma from "./db";
import type { Finding, RepairOutcome, VerificationReport } from "./verification/types";
import { REPORT_SCHEMA_VERSION } from "./verification/types";

/**
 * Persistence for verification runs and repair attempts.
 *
 * Every write is best-effort with a warning, like the activity feed: a report
 * that fails to save must never fail the build it describes. Reads parse
 * defensively, because a row written by an older shape must not break the
 * panel that shows it.
 */

const warn = (what: string, e: unknown) => console.warn(`[quality] ${what}:`, (e as Error)?.message ?? e);

export async function startQualityRun(projectId: string, trigger: string, generation: number): Promise<string | null> {
  try {
    const row = await prisma.qualityRun.create({ data: { projectId, trigger, generation, status: "running", stage: "Starting" } });
    return row.id;
  } catch (e) {
    warn("could not record a verification run", e);
    return null;
  }
}

export async function setQualityStage(id: string | null, stage: string): Promise<void> {
  if (!id) return;
  try {
    await prisma.qualityRun.update({ where: { id }, data: { stage: stage.slice(0, 200) } });
  } catch (e) {
    warn("could not update the stage", e);
  }
}

export async function completeQualityRun(id: string | null, report: VerificationReport): Promise<boolean> {
  if (!id) return false;
  try {
    await prisma.qualityRun.update({
      where: { id },
      data: {
        status: "completed",
        outcome: report.outcome,
        schemaVersion: report.schemaVersion,
        report: JSON.stringify(report),
        passed: report.summary.passed,
        failed: report.summary.failed,
        skipped: report.summary.skipped,
        errored: report.summary.error,
        blocking: report.summary.blocking,
        warnings: report.summary.warnings,
        stage: null,
        completedAt: new Date(),
      },
    });
    return true;
  } catch (e) {
    warn("could not save the report", e);
    return false;
  }
}

export async function failQualityRun(id: string | null, error: string): Promise<void> {
  if (!id) return;
  try {
    await prisma.qualityRun.update({
      where: { id },
      data: { status: "error", error: error.slice(0, 2000), stage: null, completedAt: new Date() },
    });
  } catch (e) {
    warn("could not mark the run failed", e);
  }
}

const targetSummary = (f: Finding) => ({ key: f.key, class: f.class, message: f.message.slice(0, 300), file: f.file, route: f.route, blocking: f.blocking });

export async function startRepairAttempt(args: {
  qualityRunId: string | null;
  attempt: number;
  strategy: "deterministic" | "agent";
  targets: Finding[];
  plan: string;
  beforeBlocking: number;
  checkpointBeforeId?: string | null;
}): Promise<string | null> {
  if (!args.qualityRunId) return null;
  try {
    const row = await prisma.repairAttempt.create({
      data: {
        qualityRunId: args.qualityRunId,
        attempt: args.attempt,
        strategy: args.strategy,
        targets: JSON.stringify(args.targets.map(targetSummary)),
        plan: args.plan.slice(0, 20_000),
        beforeBlocking: args.beforeBlocking,
        checkpointBeforeId: args.checkpointBeforeId ?? null,
        outcome: "running",
      },
    });
    return row.id;
  } catch (e) {
    warn("could not record a repair attempt", e);
    return null;
  }
}

export async function finishRepairAttempt(
  id: string | null,
  data: {
    outcome: RepairOutcome;
    filesChanged: string[];
    afterBlocking?: number;
    rollbackReason?: string;
    checkpointAfterId?: string | null;
  },
): Promise<void> {
  if (!id) return;
  try {
    await prisma.repairAttempt.update({
      where: { id },
      data: {
        outcome: data.outcome,
        filesChanged: JSON.stringify(data.filesChanged),
        afterBlocking: data.afterBlocking ?? null,
        rollbackReason: data.rollbackReason?.slice(0, 2000) ?? null,
        checkpointAfterId: data.checkpointAfterId ?? null,
        completedAt: new Date(),
      },
    });
  } catch (e) {
    warn("could not finish the repair attempt", e);
  }
}

export function parseReport(raw: string | null): VerificationReport | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as VerificationReport;
    if (parsed?.schemaVersion !== REPORT_SCHEMA_VERSION || !Array.isArray(parsed.checks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The newest finished verification for a project, for the gates and the panel. */
export async function latestCompletedRun(projectId: string) {
  return prisma.qualityRun.findFirst({
    where: { projectId, status: "completed" },
    orderBy: { startedAt: "desc" },
  });
}
