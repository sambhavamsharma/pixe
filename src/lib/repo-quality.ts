import type { CheckResult } from "./verification/types";

/**
 * A repository run's checks as a structured report.
 *
 * Repo mode verifies with the repository's own tooling - its test, lint,
 * typecheck or build scripts, run with its own package manager - plus the
 * mergeability check, never with Next.js-specific checks it may have nothing
 * to do with. This turns those outcomes into the same CheckResult shape the
 * website pipeline produces, so both modes show one kind of report.
 */

export interface RepoCheckOutcome {
  command: string;
  passed: boolean;
  output: string;
}

export function repoChecksToResults(args: {
  outcomes: RepoCheckOutcome[];
  /** command -> whether it passed before the change; false means it was already failing. */
  baseline: Record<string, boolean>;
  integration: { passed: boolean; report: string; mergeUntested: boolean };
  changed: { files: number; repoOps: number };
  packageManagerNote?: string;
}): CheckResult[] {
  const out: CheckResult[] = [];

  out.push({
    id: "repo:changed",
    category: "static",
    name: "The request changed the repository",
    status: args.changed.files || args.changed.repoOps ? "passed" : "failed",
    severity: "blocking",
    message: args.changed.files
      ? `${args.changed.files} file(s) changed`
      : args.changed.repoOps
        ? `${args.changed.repoOps} git operation(s), no file changes`
        : "Nothing was changed",
    repairable: false,
    durationMs: 0,
  });

  if (!args.outcomes.length) {
    out.push({
      id: "repo-check:none",
      category: "build",
      name: "Repository checks",
      status: "skipped",
      severity: "warning",
      message: "No test, lint, typecheck or build script was found, so nothing could be run",
      skippedReason: "no check commands",
      repairable: false,
      durationMs: 0,
    });
  }

  for (const o of args.outcomes) {
    const preExisting = !o.passed && args.baseline[o.command] === false;
    out.push({
      id: `repo-check:${o.command}`,
      category: "build",
      name: o.command,
      status: o.passed ? "passed" : "failed",
      // Already failing before the change: reported, never blamed on it.
      severity: preExisting ? "warning" : "blocking",
      message: o.passed ? "passed" : preExisting ? "failing, but it was already failing before this change" : "failed after the change",
      ...(o.passed ? {} : { evidence: [{ kind: "command-output" as const, text: o.output }] }),
      repairable: !o.passed && !preExisting,
      durationMs: 0,
    });
  }

  out.push({
    id: "repo:merge",
    category: "build",
    name: "The branch merges cleanly into its base",
    status: args.integration.mergeUntested ? "skipped" : args.integration.passed ? "passed" : "failed",
    severity: args.integration.mergeUntested ? "warning" : "blocking",
    message: args.integration.mergeUntested
      ? "The base branch could not be fetched, so mergeability is untested"
      : args.integration.passed
        ? "No conflicts with the base branch"
        : "The branch does not merge cleanly",
    ...(args.integration.passed ? {} : { evidence: [{ kind: "text" as const, text: args.integration.report }] }),
    ...(args.integration.mergeUntested ? { skippedReason: "base branch unavailable" } : {}),
    repairable: !args.integration.passed && !args.integration.mergeUntested,
    durationMs: 0,
  });

  if (args.packageManagerNote) {
    out.push({
      id: "repo:package-manager",
      category: "static",
      name: "Checks ran with the repository's own package manager",
      status: "failed",
      severity: "warning",
      message: args.packageManagerNote,
      repairable: false,
      durationMs: 0,
    });
  }
  return out;
}
