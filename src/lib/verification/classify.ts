import type { CheckResult, FailureClass, Finding } from "./types";

/**
 * Deterministic failure classification.
 *
 * Reads the evidence a check recorded - compiler output, the dev-server log,
 * a browser stack - and names the problem by rule. The repair loop plans from
 * these, and a model is only ever asked to fix a finding, never to say what
 * went wrong: a small model asked "why does this page 500?" will produce a
 * confident answer whether or not it read the log.
 */

const MAX_FINDING_EVIDENCE = 1_500;

/** `app/page.tsx(12,5): error TS2307: Cannot find module './hero'.` */
const TSC_LINE = /^([^\s(][^(]*?)\((\d+),(\d+)\): error (TS\d+): (.+)$/;

/** Turbopack and webpack both say this, with slightly different framing. */
const MODULE_NOT_FOUND =
  /Module not found: (?:Error: )?Can't resolve ['"]([^'"]+)['"]/g;

/** A file:line the dev server points at when a route fails to compile. */
const LOG_LOCATION = /\.\/((?:app|components|lib|hooks|types)\/[\w./()[\]-]+\.(?:tsx?|jsx?|css)):(\d+)/;

const isLocalSpecifier = (spec: string) =>
  spec.startsWith(".") ||
  spec.startsWith("/") ||
  spec.startsWith("@/") ||
  /^(app|components|lib|hooks|types)\//.test(spec);

const clip = (text: string | undefined) =>
  text && text.length > MAX_FINDING_EVIDENCE ? text.slice(0, MAX_FINDING_EVIDENCE) + "…" : text;

const evidenceText = (check: CheckResult) =>
  (check.evidence ?? []).map((e) => e.text).join("\n");

const normaliseFile = (file: string) =>
  file.replace(/\\/g, "/").replace(/^\/?home\/user\//, "").replace(/^\.\//, "").trim();

function finding(
  check: CheckResult,
  cls: FailureClass,
  message: string,
  extra: Partial<Pick<Finding, "file" | "line" | "route" | "evidence">> = {},
): Finding {
  const where = extra.file
    ? `${extra.file}${extra.line ? `:${extra.line}` : ""}`
    : extra.route ?? check.route ?? check.id;
  return {
    key: `${cls}:${where}:${cls === "typescript" || cls === "invalid-import" ? message.slice(0, 80) : ""}`,
    class: cls,
    checkId: check.id,
    message,
    ...(extra.file ? { file: extra.file } : {}),
    ...(extra.line ? { line: extra.line } : {}),
    ...((extra.route ?? check.route) ? { route: extra.route ?? check.route } : {}),
    evidence: clip(extra.evidence ?? evidenceText(check)),
    blocking: check.severity === "blocking",
    repairable: check.repairable,
  };
}

/** Findings in TypeScript compiler output, one per error line. */
export function parseTscOutput(check: CheckResult, output: string): Finding[] {
  const out: Finding[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const m = TSC_LINE.exec(raw.trim());
    if (!m) continue;
    const file = normaliseFile(m[1]);
    const line = Number(m[2]);
    const code = m[4];
    const msg = m[5];

    let cls: FailureClass = "typescript";
    if (code === "TS2307" || code === "TS2792") {
      const spec = /['"]([^'"]+)['"]/.exec(msg)?.[1] ?? "";
      cls = spec && !isLocalSpecifier(spec) ? "missing-dependency" : "invalid-import";
    } else if (code === "TS2305" || code === "TS2614" || code === "TS2724" || code === "TS1192") {
      // Imports a name the module does not export.
      cls = "invalid-import";
    }
    out.push(finding(check, cls, `${code}: ${msg}`, { file, line, evidence: raw.trim() }));
  }
  return out;
}

/** Findings in a dev-server or build log: unresolved modules and compile errors. */
export function parseBuildLog(check: CheckResult, log: string): Finding[] {
  const out: Finding[] = [];
  const location = LOG_LOCATION.exec(log);
  const file = location ? normaliseFile(location[1]) : undefined;
  const line = location ? Number(location[2]) : undefined;

  for (const m of log.matchAll(MODULE_NOT_FOUND)) {
    const spec = m[1] ?? "";
    out.push(
      finding(
        check,
        isLocalSpecifier(spec) ? "invalid-import" : "missing-dependency",
        `Cannot resolve "${spec}"`,
        { file, line, evidence: log },
      ),
    );
  }

  // Turbopack's panic over a stylesheet import whose package is missing.
  if (/leaves the filesystem root|globals\.css/i.test(log) && /panic|Error/i.test(log) && !out.length) {
    out.push(finding(check, "stylesheet", "The stylesheet failed to compile", { file, evidence: log }));
  }

  if (!out.length && /\b(PrismaClient|prisma|SQLITE|database)\b/i.test(log) && /error/i.test(log)) {
    out.push(finding(check, "database", "A database operation failed on the server", { file, line, evidence: log }));
  }

  if (!out.length && /(Type error|SyntaxError|Error:|⨯)/.test(log)) {
    const first = log.split(/\r?\n/).find((l) => /(Type error|SyntaxError|Error:|⨯)/.test(l))?.trim();
    out.push(
      finding(check, "build", first?.slice(0, 200) ?? "The project failed to compile", {
        file,
        line,
        evidence: log,
      }),
    );
  }
  return out;
}

/**
 * Every finding in a set of checks, deduplicated.
 *
 * Several checks see the same root cause - a missing module fails the type
 * check, the route that imports it and the build - and the repair loop should
 * plan one fix for it, not three.
 */
export function classifyChecks(checks: CheckResult[]): Finding[] {
  const all: Finding[] = [];

  for (const check of checks) {
    if (check.status === "passed" || check.status === "skipped") continue;

    // A check that could not run says nothing about the application.
    if (check.status === "error") {
      all.push(finding(check, "infrastructure", check.message));
      continue;
    }

    all.push(...classifyFailedCheck(check));
  }

  const seen = new Map<string, Finding>();
  for (const f of all) {
    const existing = seen.get(f.key);
    // Keep the most serious sighting of a shared root cause.
    if (!existing || (!existing.blocking && f.blocking)) seen.set(f.key, f);
  }
  return [...seen.values()];
}

function classifyFailedCheck(check: CheckResult): Finding[] {
  const text = evidenceText(check);
  const id = check.id;

  if (id === "typescript") {
    const parsed = parseTscOutput(check, text);
    return parsed.length ? parsed : [finding(check, "typescript", check.message)];
  }
  if (id === "build") {
    const fromTsc = parseTscOutput(check, text);
    const fromLog = parseBuildLog(check, text);
    const found = [...fromTsc, ...fromLog];
    return found.length ? found : [finding(check, "build", check.message)];
  }
  if (id === "stylesheet-import") return [finding(check, "stylesheet", check.message, { file: "app/layout.tsx" })];
  if (id === "starter-page") return [finding(check, "starter-page", check.message, { file: "app/page.tsx" })];
  if (id === "page-exists") return [finding(check, "invalid-file", check.message, { file: "app/page.tsx" })];
  if (id.startsWith("local-imports")) return [finding(check, "invalid-import", check.message, { file: check.file })];
  if (id === "dependencies") return [finding(check, "missing-dependency", check.message)];
  if (id === "config" || id.startsWith("config:")) return [finding(check, "config", check.message, { file: check.file })];
  if (id === "env") return [finding(check, "missing-env", check.message)];
  if (id === "server") return [finding(check, "server-startup", check.message)];

  if (id.startsWith("route:")) {
    const fromLog = parseBuildLog(check, text);
    if (fromLog.length) return fromLog.map((f) => ({ ...f, route: check.route }));
    return [finding(check, "broken-route", check.message)];
  }
  if (id.startsWith("runtime:")) return [finding(check, "runtime-exception", check.message)];
  if (id.startsWith("console:")) return [finding(check, "console-error", check.message)];
  if (id.startsWith("requests:")) {
    // One check per route covers every failed request on it; name the worst.
    if (/\/_next\/static\//.test(text)) return [finding(check, "bundle-failure", check.message)];
    if (/\/api\//.test(text)) return [finding(check, "api-failure", check.message)];
    return [finding(check, "missing-asset", check.message)];
  }
  if (id.startsWith("links:")) return [finding(check, "broken-link", check.message)];
  if (id.startsWith("a11y:")) return [finding(check, "accessibility", check.message)];
  if (id.startsWith("forms:")) return [finding(check, "form-validation", check.message)];
  if (id === "spec-coverage" || id.startsWith("spec:")) return [finding(check, "spec-coverage", check.message)];
  if (id === "visual-review") return [finding(check, "visual", check.message)];

  if (id.startsWith("acceptance:")) {
    if (/auth|unauthori[sz]ed|forbidden|401|403/i.test(id + " " + check.message)) {
      return [finding(check, "auth", check.message)];
    }
    if (/validat|invalid/i.test(id + " " + check.message)) {
      return [finding(check, "form-validation", check.message)];
    }
    if (/prisma|database|sqlite|persist/i.test(text + " " + check.message)) {
      return [finding(check, "database", check.message)];
    }
    return [finding(check, "acceptance", check.message)];
  }

  return [finding(check, "unknown", check.message)];
}
