import prisma from "./db";
import { parseReport } from "./quality-store";
import type { VerificationOutcome } from "./verification/types";

/**
 * Whether a project may be exported or deployed, and what the user must
 * accept first.
 *
 * Enforced on the server - the download route and the deploy procedure both
 * call this - because a gate that only hides a button is not a gate. A build
 * that passed every check exports directly. One with warnings or skipped
 * checks needs the user to accept those. One that failed, could not be fully
 * checked, was never verified, or changed since it was verified needs an
 * explicit acceptance of known blocking problems.
 */

export type Acknowledgement = "none" | "warnings" | "blocking";

export interface GateState {
  outcome: VerificationOutcome | "unverified";
  /** The project changed after this verification ran. */
  stale: boolean;
  /** What the user has to accept to export it. */
  requires: Acknowledgement;
  qualityRunId: string | null;
  completedAt: string | null;
  summary: { passed: number; failed: number; skipped: number; errored: number; blocking: number; warnings: number } | null;
  blocking: string[];
  warnings: string[];
}

export function requiredAcknowledgement(outcome: GateState["outcome"], stale: boolean): Acknowledgement {
  if (stale) return "blocking";
  if (outcome === "verified") return "none";
  if (outcome === "verified_with_warnings") return "warnings";
  return "blocking";
}

/** Whether what the user accepted covers what the build needs. */
export function gateAllows(requires: Acknowledgement, accepted: Acknowledgement | null | undefined): boolean {
  if (requires === "none") return true;
  if (requires === "warnings") return accepted === "warnings" || accepted === "blocking";
  return accepted === "blocking";
}

export function parseAcknowledgement(raw: string | null | undefined): Acknowledgement | null {
  return raw === "warnings" || raw === "blocking" || raw === "none" ? raw : null;
}

export async function exportGate(projectId: string): Promise<GateState> {
  const [project, run] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId }, select: { generation: true } }),
    prisma.qualityRun.findFirst({ where: { projectId, status: "completed", trigger: { not: "export" } }, orderBy: { startedAt: "desc" } }),
  ]);
  if (!run || !run.outcome) {
    return { outcome: "unverified", stale: false, requires: "blocking", qualityRunId: null, completedAt: null, summary: null, blocking: [], warnings: [] };
  }
  const outcome = run.outcome as VerificationOutcome;
  const stale = (project?.generation ?? 0) > run.generation;
  const report = parseReport(run.report);
  return {
    outcome,
    stale,
    requires: requiredAcknowledgement(outcome, stale),
    qualityRunId: run.id,
    completedAt: run.completedAt?.toISOString() ?? null,
    summary: { passed: run.passed, failed: run.failed, skipped: run.skipped, errored: run.errored, blocking: run.blocking, warnings: run.warnings },
    blocking: (report?.blocking ?? []).slice(0, 30),
    warnings: (report?.warnings ?? []).slice(0, 30),
  };
}

/** The verification block written into the archive. */
export function archiveVerification(gate: GateState) {
  return {
    outcome: gate.outcome,
    completedAt: gate.completedAt ?? "never",
    stale: gate.stale,
    passed: gate.summary?.passed ?? 0,
    failed: gate.summary?.failed ?? 0,
    skipped: gate.summary?.skipped ?? 0,
    errored: gate.summary?.errored ?? 0,
    blocking: gate.blocking,
    warnings: gate.warnings,
  };
}
