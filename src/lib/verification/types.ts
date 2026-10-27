/**
 * The shape of a verification run - what was checked, what was found, and
 * what that means for the build.
 *
 * Verification used to be one function returning `{ passed, report }`, where
 * `report` was prose for the agent to read. That was enough to steer a coding
 * agent and useless for everything else: nothing could tell a type error from
 * a page that threw in the browser, a check that failed from a check that never
 * ran because Chromium was missing, or a build that passed from one that was
 * merely never looked at. Every one of those distinctions matters to a repair
 * loop deciding what to fix and to a user deciding whether to ship.
 *
 * Versioned, because reports are persisted (QualityRun.report) and read back by
 * the UI long after the code that wrote them has changed.
 */

export const REPORT_SCHEMA_VERSION = 1 as const;

export type CheckCategory =
  | "static"
  | "build"
  | "runtime"
  | "route"
  | "browser"
  | "functional"
  | "accessibility"
  | "visual"
  | "spec";

/**
 * `failed` is the application's fault: the check ran and found a problem.
 * `error` is the check's fault: it could not run (no browser, a command that
 * crashed, a malformed response). `skipped` is a check that did not apply or
 * whose precondition was absent, with the reason recorded. Only `passed` is
 * evidence that something works.
 */
export type CheckStatus = "passed" | "failed" | "skipped" | "error";

/**
 * How much a non-passing result matters.
 *
 *   blocking - the build is not acceptable while this fails, or while this
 *              could not be checked at all.
 *   warning  - worth fixing and worth telling the user about before export,
 *              but a site with it still works.
 *   info     - recorded for completeness; never changes the outcome.
 */
export type CheckSeverity = "blocking" | "warning" | "info";

export type EvidenceKind =
  | "command-output"
  | "log"
  | "stack"
  | "browser"
  | "http"
  | "screenshot"
  | "text";

export interface Evidence {
  kind: EvidenceKind;
  text: string;
}

export interface CheckResult {
  /**
   * Stable across runs for the same thing, so a before/after comparison can
   * line them up: "typescript", "route:/about", "runtime:/about".
   */
  id: string;
  category: CheckCategory;
  name: string;
  status: CheckStatus;
  severity: CheckSeverity;
  message: string;
  route?: string;
  file?: string;
  evidence?: Evidence[];
  /** Whether the repair loop may attempt this one. */
  repairable: boolean;
  durationMs: number;
  skippedReason?: string;
}

export type VerificationOutcome =
  /** Every blocking and warning-level check ran and passed. */
  | "verified"
  /** Nothing blocking failed, but warning-level checks failed or could not run. */
  | "verified_with_warnings"
  /** Nothing blocking failed - but a blocking check could not run, so nobody knows. */
  | "incomplete"
  /** A blocking check ran and failed. */
  | "failed";

export interface VerificationSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  error: number;
  /** Blocking checks that failed or could not run. */
  blocking: number;
  /** Warning-level checks that failed or could not run. */
  warnings: number;
}

/**
 * What kind of problem a failure is, decided from its evidence by
 * deterministic rules - see classify.ts. A model may later explain or fix it,
 * but never decides what was observed.
 */
export type FailureClass =
  | "typescript"
  | "missing-dependency"
  | "invalid-import"
  | "stylesheet"
  | "starter-page"
  | "invalid-file"
  | "config"
  | "missing-env"
  | "build"
  | "server-startup"
  | "broken-route"
  | "runtime-exception"
  | "console-error"
  | "bundle-failure"
  | "missing-asset"
  | "broken-link"
  | "api-failure"
  | "form-validation"
  | "database"
  | "auth"
  | "accessibility"
  | "visual"
  | "spec-coverage"
  | "acceptance"
  | "infrastructure"
  | "unknown";

export interface Finding {
  /** Dedupe key: the same problem seen by two checks is one finding. */
  key: string;
  class: FailureClass;
  checkId: string;
  message: string;
  file?: string;
  line?: number;
  route?: string;
  /** The observed evidence, verbatim and truncated - never paraphrased. */
  evidence?: string;
  blocking: boolean;
  repairable: boolean;
}

export type RepairOutcome =
  | "running"
  /** The change made things better and introduced nothing new; kept. */
  | "applied"
  /** The change made things worse or no better; the previous files were put back. */
  | "reverted"
  /** Nothing was changed. */
  | "no-change"
  /** Rolling back was unsafe - something else changed the same files. */
  | "conflict"
  /** The attempt itself could not run (no model, a provider error, a crash). */
  | "error";

export interface RepairAttemptSummary {
  attempt: number;
  strategy: "deterministic" | "agent";
  /** Finding keys the attempt was aimed at. */
  targets: string[];
  outcome: RepairOutcome;
  filesChanged: string[];
  rollbackReason?: string;
  beforeBlocking: number;
  afterBlocking?: number;
  durationMs?: number;
}

export type VerificationMode =
  /** What the build agents call between edits: static, routes, runtime. */
  | "quick"
  /** A named subset, after a repair: what failed, plus a regression subset. */
  | "targeted"
  /** Everything that applies, including the production build and a11y. */
  | "full";

export interface VerificationReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  runId: string;
  projectId: string;
  mode: VerificationMode;
  startedAt: string;
  completedAt: string;
  checks: CheckResult[];
  summary: VerificationSummary;
  outcome: VerificationOutcome;
  /** Ids of blocking checks that failed or could not run. */
  blocking: string[];
  /** Ids of warning-level checks that failed or could not run. */
  warnings: string[];
  findings: Finding[];
  repairAttempts: RepairAttemptSummary[];
}
