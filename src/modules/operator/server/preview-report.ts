import type { CheckResult, VerificationReport } from "@/lib/verification/types";

const COVERAGE = {
  static: "Source and TypeScript",
  build: "Production build",
  runtime: "Preview server",
  route: "Page responses",
  browser: "Browser runtime and links",
  functional: "Functional checks",
  accessibility: "Automated accessibility",
  visual: "Visual checks",
  spec: "Specification checks",
} satisfies Record<CheckResult["category"], string>;

const OUTCOMES = {
  verified: ["Verified", "The preview passed all applicable blocking and warning-level checks."],
  verified_with_warnings: ["Verified with warnings", "The preview passed its blocking checks. Review the warnings below."],
  incomplete: ["Verification incomplete", "Some required checks could not run. Resolve the listed gaps and rerun the review."],
  failed: ["Changes required", "One or more blocking checks failed. Fix the findings and rerun the review."],
} satisfies Record<VerificationReport["outcome"], [string, string]>;

const brief = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 190);
const joinedWithLimit = (items: string[], limit: number) => items.slice(0, limit).join(", ") + (items.length > limit ? ` and ${items.length - limit} more` : "");

export function previewReportDetails(report: VerificationReport) {
  const checks = report.checks;
  const routes = [...new Set(checks.filter((check) => check.category === "route" && check.route).map((check) => check.route!))];
  const coverage = Object.entries(COVERAGE).flatMap(([category, label]) => {
    const group = checks.filter((check) => check.category === category);
    const attempted = group.filter((check) => check.status !== "skipped");
    if (!attempted.length) return [];
    if (category === "visual" && attempted.every((check) => check.id.startsWith("screenshot:"))) {
      return attempted.map((check) => check.status === "passed" ? "Preview screenshot captured" : "Preview screenshot unavailable");
    }
    const passed = attempted.filter((check) => check.status === "passed").length;
    return [`${label} · ${passed}/${attempted.length} passed`];
  });

  const findings = checks.filter((check) => check.status === "failed" || check.status === "error");
  findings.sort((a, b) => Number(b.severity === "blocking") - Number(a.severity === "blocking"));
  const skippedByReason = new Map<string, number>();
  for (const check of checks) {
    if (check.status !== "skipped") continue;
    const reason = brief(check.skippedReason || check.message || "Reason unavailable");
    skippedByReason.set(reason, (skippedByReason.get(reason) ?? 0) + 1);
  }
  const skipped = [...skippedByReason.entries()].slice(0, 4).map(([reason, count]) => `${reason} (${count})`);
  if (skippedByReason.size > 4) skipped.push(`${skippedByReason.size - 4} additional reasons in the project’s verification record.`);

  const duration = Date.parse(report.completedAt) - Date.parse(report.startedAt);
  const [status, decision] = OUTCOMES[report.outcome] ?? ["Outcome unavailable", "Review individual checks in the project’s verification record."];
  return {
    status, decision, coverage, skipped,
    routes: routes.length ? `${routes.length} ${routes.length === 1 ? "route" : "routes"} in scope · ${joinedWithLimit(routes, 8)}` : null,
    duration: Number.isFinite(duration) && duration >= 0 ? `${Math.max(1, Math.round(duration / 1000))} sec` : null,
    findings: findings.slice(0, 5).map((check) => ({
      label: `${check.severity === "blocking" ? "Blocking" : check.status === "error" ? "Check error" : "Finding"} · ${brief(check.name)}`,
      detail: brief(check.message),
    })),
    moreFindings: Math.max(0, findings.length - 5),
  };
}
