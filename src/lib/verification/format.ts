import type { CheckResult, VerificationReport } from "./types";

/**
 * A report as the build agents read it.
 *
 * The structured report is for the repair loop and the UI; an agent gets prose
 * with the same headings verifyApp has always used, the evidence quoted
 * verbatim, and one instruction at the end. Infrastructure problems (no
 * browser, a check that crashed) are listed separately as not the agent's to
 * fix, so it does not spend turns rewriting correct code to satisfy a check
 * that never ran.
 */

/** Whether the build agents' own gate is open: nothing blocking actually failed. */
export function agentGatePassed(report: VerificationReport): boolean {
  return !report.checks.some((c) => c.severity === "blocking" && c.status === "failed");
}

const evidenceOf = (c: CheckResult, max = 3_000) =>
  (c.evidence ?? [])
    .filter((e) => e.kind !== "screenshot")
    .map((e) => e.text)
    .join("\n")
    .slice(0, max);

const indent = (text: string, pad = "    ") =>
  text
    .split("\n")
    .map((l) => pad + l)
    .join("\n");

export function formatForAgent(report: VerificationReport, fileInventory?: string[]): string {
  const failed = report.checks.filter((c) => c.status === "failed");
  const blocking = failed.filter((c) => c.severity === "blocking");
  const warnings = failed.filter((c) => c.severity === "warning");
  const infra = report.checks.filter((c) => c.status === "error" && c.severity !== "info");
  const routes = report.checks.filter((c) => c.id.startsWith("route:") && c.status === "passed").map((c) => c.route);
  const ranInBrowser = report.checks.some((c) => c.id.startsWith("runtime:") && c.status === "passed");

  let text: string;
  if (!blocking.length) {
    text =
      `OK — TypeScript is clean and all ${routes.length} route(s) render (HTTP 200): ${routes.join(", ")}.` +
      (ranInBrowser ? " They also ran in a browser without throwing." : "");
  } else {
    const sections: string[] = [];
    const byId = (pred: (c: CheckResult) => boolean) => blocking.filter(pred);

    const tsc = byId((c) => c.id === "typescript");
    if (tsc.length) sections.push(`[TypeScript errors]\n${evidenceOf(tsc[0], 6_000)}`);

    for (const c of byId((c) => c.id === "stylesheet-import" || c.id === "page-exists" || c.id === "starter-page" || c.id === "config")) {
      const heading = c.id === "stylesheet-import" ? "No styling" : c.id === "starter-page" ? "Not built" : c.id === "config" ? "Configuration" : "Missing";
      sections.push(`[${heading}] ${c.message}`);
    }

    const imports = byId((c) => c.id === "local-imports");
    if (imports.length) {
      sections.push(
        `[Missing files] These imports point at files that do not exist. Create each at the path given, or remove the import:\n${indent(evidenceOf(imports[0]))}`,
      );
    }

    const broken = byId((c) => c.id.startsWith("route:") || c.id === "server");
    if (broken.length) {
      const lines = broken.map((c) => `  ${c.message}`).join("\n");
      const log = broken.map((c) => (c.evidence ?? []).find((e) => e.kind === "log")?.text).find(Boolean);
      sections.push(`[Page render] These routes did not return HTTP 200:\n${lines}` + (log ? `\n\n[Dev server output]\n${log}` : ""));
    }

    const runtime = byId((c) => c.id.startsWith("runtime:") || c.id.startsWith("requests:"));
    if (runtime.length) {
      sections.push(
        "[Runtime errors] These routes return HTTP 200 but fail in a real browser, so visitors get a broken page. Fix the code that throws:\n" +
          runtime.map((c) => `  ${c.route ?? c.id}: ${c.message}\n${indent(evidenceOf(c, 1_500))}`).join("\n"),
      );
    }

    const spec = byId((c) => c.category === "spec");
    if (spec.length) {
      sections.push(
        "[Spec coverage] The specification requires these and the files do not have them. Implement each exactly as specified:\n" +
          spec.map((c) => indent(evidenceOf(c) || c.message, "  - ")).join("\n"),
      );
    }

    const acceptance = byId((c) => c.id.startsWith("acceptance:"));
    if (acceptance.length) {
      sections.push(
        "[Acceptance tests] The app does not yet do what it is for:\n" +
          acceptance.map((c) => `  - ${c.name}: ${c.message}`).join("\n"),
      );
    }

    const build = byId((c) => c.id === "build");
    if (build.length) sections.push(`[Production build] ${build[0].message}\n${evidenceOf(build[0], 3_000)}`);

    const other = blocking.filter(
      (c) =>
        !tsc.includes(c) &&
        !imports.includes(c) &&
        !broken.includes(c) &&
        !runtime.includes(c) &&
        !spec.includes(c) &&
        !acceptance.includes(c) &&
        !build.includes(c) &&
        !["stylesheet-import", "page-exists", "starter-page", "config"].includes(c.id),
    );
    for (const c of other) sections.push(`[${c.name}] ${c.message}`);

    text = "VERIFICATION FAILED — fix the following, then call verifyApp again:\n\n" + sections.join("\n\n");
  }

  if (warnings.length) {
    text +=
      "\n\n[Also seen - fix any your code causes]\n" +
      warnings
        .slice(0, 12)
        .map((c) => `  ${c.route ? c.route + " " : ""}${c.message}`)
        .join("\n");
  }
  if (infra.length) {
    text +=
      "\n\n[Not checked - not your code, do not try to fix]\n" +
      infra.map((c) => `  ${c.name}: ${c.message}`).join("\n");
  }
  if (fileInventory) {
    text +=
      `\n\nFiles you have created so far (${fileInventory.length}): ${fileInventory.join(", ") || "none"}` +
      (fileInventory.length < 3
        ? "\nThis is too few. Split the UI into separate component files under app/ and create them now."
        : "");
  }
  return text;
}

/** One line for the activity feed. */
export function headline(report: VerificationReport): string {
  const s = report.summary;
  const label =
    report.outcome === "verified"
      ? "Verified"
      : report.outcome === "verified_with_warnings"
        ? "Verified with warnings"
        : report.outcome === "incomplete"
          ? "Not fully verified"
          : "Checks failed";
  return `${label}: ${s.passed} passed, ${s.failed} failed, ${s.error} could not run, ${s.skipped} skipped`;
}
