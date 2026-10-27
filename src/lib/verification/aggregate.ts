import { classifyChecks } from "./classify";
import {
  REPORT_SCHEMA_VERSION,
  type CheckResult,
  type Evidence,
  type RepairAttemptSummary,
  type VerificationMode,
  type VerificationOutcome,
  type VerificationReport,
  type VerificationSummary,
} from "./types";

/**
 * Turning a list of check results into a verdict.
 *
 * Pure, so the rules that decide whether a build may ship are tested directly
 * rather than inferred from whatever a run happened to produce.
 */

/** Evidence is kept verbatim but bounded: a 4MB build log is not a report. */
export const MAX_EVIDENCE_CHARS = 4_000;
const MAX_EVIDENCE_PER_CHECK = 4;

const notPassing = (c: CheckResult) => c.status !== "passed";

/** A check that counts against the build at its severity: failed, or unable to run. */
const counts = (c: CheckResult) => c.status === "failed" || c.status === "error";

/**
 * Whether a blocking check left the build unknown rather than broken.
 *
 * A blocking check that was skipped is treated as unknown, not as passed:
 * "the runtime check was skipped because no browser launched" must not read
 * as "the page runs without errors".
 */
const unknownBlocking = (c: CheckResult) =>
  c.severity === "blocking" && (c.status === "error" || c.status === "skipped");

export function outcomeOf(checks: CheckResult[]): VerificationOutcome {
  if (checks.some((c) => c.severity === "blocking" && c.status === "failed")) {
    return "failed";
  }
  if (checks.some(unknownBlocking)) return "incomplete";
  if (checks.some((c) => c.severity === "warning" && notPassing(c))) {
    return "verified_with_warnings";
  }
  // An empty run verified nothing; it must not read as a clean bill of health.
  if (!checks.some((c) => c.status === "passed")) return "incomplete";
  return "verified";
}

export function summarize(checks: CheckResult[]): VerificationSummary {
  return {
    total: checks.length,
    passed: checks.filter((c) => c.status === "passed").length,
    failed: checks.filter((c) => c.status === "failed").length,
    skipped: checks.filter((c) => c.status === "skipped").length,
    error: checks.filter((c) => c.status === "error").length,
    blocking: checks.filter(
      (c) => c.severity === "blocking" && (counts(c) || c.status === "skipped"),
    ).length,
    warnings: checks.filter((c) => c.severity === "warning" && notPassing(c)).length,
  };
}

export function truncateEvidence(text: string, max = MAX_EVIDENCE_CHARS): string {
  if (text.length <= max) return text;
  // The end of a log is where the error usually is; keep both ends.
  const head = Math.floor(max * 0.35);
  const tail = max - head - 40;
  return `${text.slice(0, head)}\n… [${text.length - head - tail} chars omitted] …\n${text.slice(-tail)}`;
}

/** Bounds a check's evidence so a report stays a reasonable size to persist. */
export function boundCheck(check: CheckResult): CheckResult {
  if (!check.evidence?.length) return check;
  const evidence: Evidence[] = check.evidence
    .filter((e) => e.text && e.text.trim())
    .slice(0, MAX_EVIDENCE_PER_CHECK)
    .map((e) => ({ kind: e.kind, text: truncateEvidence(e.text) }));
  return { ...check, evidence };
}

export function buildReport(args: {
  runId: string;
  projectId: string;
  mode: VerificationMode;
  startedAt: Date;
  completedAt?: Date;
  checks: CheckResult[];
  repairAttempts?: RepairAttemptSummary[];
}): VerificationReport {
  const checks = args.checks.map(boundCheck);
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    runId: args.runId,
    projectId: args.projectId,
    mode: args.mode,
    startedAt: args.startedAt.toISOString(),
    completedAt: (args.completedAt ?? new Date()).toISOString(),
    checks,
    summary: summarize(checks),
    outcome: outcomeOf(checks),
    blocking: checks
      .filter((c) => c.severity === "blocking" && notPassing(c))
      .map((c) => c.id),
    warnings: checks
      .filter((c) => c.severity === "warning" && notPassing(c))
      .map((c) => c.id),
    findings: classifyChecks(checks),
    repairAttempts: args.repairAttempts ?? [],
  };
}

/**
 * Overlay a targeted re-run onto the report it re-checked.
 *
 * A targeted run only covers what was failing plus a regression subset, so on
 * its own it would forget every check it did not repeat. Results it did repeat
 * replace the old ones; the rest are carried over.
 */
export function mergeChecks(previous: CheckResult[], rerun: CheckResult[]): CheckResult[] {
  const fresh = new Map(rerun.map((c) => [c.id, c]));
  const merged = previous.map((c) => fresh.get(c.id) ?? c);
  for (const c of rerun) {
    if (!previous.some((p) => p.id === c.id)) merged.push(c);
  }
  return merged;
}

export interface ReportComparison {
  /** Blocking problems present before and gone after. */
  fixed: string[];
  /** Blocking problems present after that were not there before. */
  introduced: string[];
  /** Warning-level problems that went away. */
  warningsFixed: string[];
  /** Warning-level problems that appeared. */
  warningsIntroduced: string[];
  /** Strictly better and nothing new broke. */
  improved: boolean;
  /** Something that was fine is now blocking. */
  regressed: boolean;
}

const failingIds = (checks: CheckResult[], severity: "blocking" | "warning") =>
  new Set(
    checks
      .filter((c) => c.severity === severity)
      .filter((c) => (severity === "blocking" ? counts(c) || c.status === "skipped" : notPassing(c)))
      .map((c) => c.id),
  );

/**
 * Did a repair help?
 *
 * Judged on check ids, not counts: three type errors replaced by three
 * different ones is the same count and a completely different program, and a
 * change that fixes the thing it was aimed at while breaking a page that used
 * to work has to be caught as the regression it is.
 */
export function compareChecks(before: CheckResult[], after: CheckResult[]): ReportComparison {
  const bBlock = failingIds(before, "blocking");
  const aBlock = failingIds(after, "blocking");
  const bWarn = failingIds(before, "warning");
  const aWarn = failingIds(after, "warning");

  const fixed = [...bBlock].filter((id) => !aBlock.has(id));
  const introduced = [...aBlock].filter((id) => !bBlock.has(id));
  const warningsFixed = [...bWarn].filter((id) => !aWarn.has(id));
  const warningsIntroduced = [...aWarn].filter((id) => !bWarn.has(id));

  // The same check id can still be failing with a different, smaller error -
  // a type check that went from nine errors to one. Count findings too.
  const beforeAll = classifyChecks(before).filter((f) => f.blocking);
  const afterAll = classifyChecks(after).filter((f) => f.blocking);
  const beforeFindings = beforeAll.length;
  const afterFindings = afterAll.length;

  // ...and the reverse: a type check that was already failing can fail with
  // new errors. tsc reports every error in the project on every run, so a type
  // error that was not there before was introduced by the change, not revealed
  // by it. Compared without line numbers, which move when code is edited.
  // Seen in an e2e run: a repair fixed two routes and added TS2488/TS2693 to
  // the file it rewrote, and was kept because no new *check* failed.
  const typeKey = (f: { checkId: string; file?: string; message: string }) => `${f.file ?? ""}|${f.message}`;
  const typeErrorsBefore = new Set(beforeAll.filter((f) => f.checkId === "typescript").map(typeKey));
  for (const f of afterAll) {
    if (f.checkId !== "typescript" || typeErrorsBefore.has(typeKey(f))) continue;
    introduced.push(`typescript (new: ${f.file ? `${f.file} ` : ""}${f.message.slice(0, 120)})`);
  }

  const regressed = introduced.length > 0;
  const improved =
    !regressed &&
    (fixed.length > 0 ||
      afterFindings < beforeFindings ||
      (aBlock.size === 0 && warningsFixed.length > 0 && warningsIntroduced.length === 0));

  return { fixed, introduced, warningsFixed, warningsIntroduced, improved, regressed };
}
