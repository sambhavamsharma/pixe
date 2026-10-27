import type { Finding, FailureClass, VerificationReport } from "@/lib/verification/types";

import { isDeterministic } from "./deterministic";

/**
 * The repair loop's decisions, as pure functions.
 *
 * What to fix next, how to fix it, and when to stop are decided here by rule
 * rather than by asking a model. A small model asked "are you done?" says yes;
 * asked "is this fixed?" it says yes. The loop only believes verification.
 */

export interface RepairBudget {
  /** Attempts per verification, deterministic and agent combined. */
  maxAttempts: number;
  /** Consecutive attempts that made nothing better before giving up. */
  maxFruitless: number;
  /** Wall-clock ceiling for the whole loop. */
  timeoutMs: number;
  /** Turns the repair agent gets per attempt. */
  agentMaxIter: number;
  /** Findings handed to one agent attempt; more than this and it loses focus. */
  maxTargetsPerAttempt: number;
}

export const DEFAULT_BUDGET: RepairBudget = {
  maxAttempts: Number(process.env.REPAIR_MAX_ATTEMPTS ?? 3),
  maxFruitless: 2,
  timeoutMs: Number(process.env.REPAIR_TIMEOUT_MS ?? 20 * 60 * 1000),
  agentMaxIter: Number(process.env.REPAIR_AGENT_MAX_ITER ?? 10),
  maxTargetsPerAttempt: 6,
};

/** Classes no code change can fix: the environment is wrong, not the app. */
const NOT_REPAIRABLE = new Set<FailureClass>(["infrastructure", "visual"]);

/** Most fundamental first: nothing else can be judged while the app does not compile. */
const PRIORITY: FailureClass[] = [
  "config",
  "invalid-file",
  "stylesheet",
  "missing-dependency",
  "invalid-import",
  "typescript",
  "build",
  "starter-page",
  "server-startup",
  "broken-route",
  "runtime-exception",
  "bundle-failure",
  "database",
  "spec-coverage",
  "acceptance",
  "auth",
  "form-validation",
  "api-failure",
  "missing-env",
  "missing-asset",
  "broken-link",
  "console-error",
  "accessibility",
  "unknown",
];

const rank = (f: Finding) => {
  const i = PRIORITY.indexOf(f.class);
  return (f.blocking ? 0 : 1000) + (i === -1 ? 999 : i);
};

export function actionableFindings(report: VerificationReport): Finding[] {
  return report.findings
    .filter((f) => f.repairable && !NOT_REPAIRABLE.has(f.class))
    .sort((a, b) => rank(a) - rank(b));
}

export interface AttemptPlan {
  strategy: "deterministic" | "agent";
  targets: Finding[];
}

/**
 * What the next attempt should go after.
 *
 * Blocking problems before warnings, always. Deterministic fixes first when
 * any apply, since they cost nothing and cannot be wrong in the way a model
 * can. Otherwise the agent gets the highest-priority findings, grouped by the
 * class of the first - a batch of type errors is one job, a type error and an
 * accessibility nit are two.
 *
 * Warnings are attempted only once nothing blocking is left, and only those a
 * code change plausibly fixes.
 */
export function planNextAttempt(
  report: VerificationReport,
  opts: { budget: RepairBudget; tried: Set<string>; agentAvailable: boolean },
): AttemptPlan | null {
  const all = actionableFindings(report);
  const blocking = all.filter((f) => f.blocking);
  const pool = blocking.length ? blocking : all.filter((f) => ["broken-link", "missing-asset", "accessibility", "console-error", "form-validation", "missing-env"].includes(f.class));
  if (!pool.length) return null;

  const deterministic = pool.filter((f) => isDeterministic(f) && !opts.tried.has(`det:${f.key}`));
  if (deterministic.length) return { strategy: "deterministic", targets: deterministic };

  if (!opts.agentAvailable) return null;
  const lead = pool[0];
  const sameKind = pool.filter((f) => f.class === lead.class);
  const rest = pool.filter((f) => f.class !== lead.class);
  const targets = [...sameKind, ...rest].slice(0, opts.budget.maxTargetsPerAttempt);
  return { strategy: "agent", targets };
}

export interface LoopState {
  attempts: number;
  fruitless: number;
  startedAt: number;
  cancelled: boolean;
  /** A rollback could not be done safely - stop touching the workspace. */
  conflict: boolean;
  /** The model cannot do this task at all; deterministic fixes may still run. */
  agentUnavailable: boolean;
}

export type StopReason =
  | "verified"
  | "nothing-actionable"
  | "attempts-exhausted"
  | "no-progress"
  | "timeout"
  | "cancelled"
  | "conflict";

/** Whether to stop before another attempt, and why. */
export function shouldStop(state: LoopState, report: VerificationReport, budget: RepairBudget, now = Date.now()): StopReason | null {
  if (state.cancelled) return "cancelled";
  if (state.conflict) return "conflict";
  if (report.outcome === "verified") return "verified";
  if (state.attempts >= budget.maxAttempts) return "attempts-exhausted";
  if (state.fruitless >= budget.maxFruitless) return "no-progress";
  if (now - state.startedAt >= budget.timeoutMs) return "timeout";
  if (!actionableFindings(report).length) return "nothing-actionable";
  return null;
}

/** The ids a targeted re-check needs: what was targeted, plus the regression guard. */
export function recheckIds(targets: Finding[]): string[] {
  return [...new Set(targets.map((t) => t.checkId))];
}

/**
 * The instructions for one agent attempt.
 *
 * Built from the findings and their recorded evidence, verbatim. The agent is
 * told exactly what was observed and where, asked to change only what that
 * requires, and told that verification - not its own say-so - decides whether
 * it worked.
 */
export function repairInstructions(
  targets: Finding[],
  attempt: number,
  /** Facts gathered from the workspace for these findings - see importContext. */
  context: string[] = [],
): string {
  const lines = targets.map((f, i) => {
    const where = [f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : null, f.route ? `route ${f.route}` : null]
      .filter(Boolean)
      .join(", ");
    const evidence = f.evidence ? `\n   Evidence:\n${f.evidence.split("\n").slice(0, 25).map((l) => `     ${l}`).join("\n")}` : "";
    return `${i + 1}. [${f.class}${f.blocking ? ", blocking" : ""}] ${f.message}${where ? `\n   Where: ${where}` : ""}${evidence}`;
  });
  return [
    `Repair attempt ${attempt}. Verification found these problems in the app. Fix exactly these and nothing else:`,
    "",
    ...lines,
    ...(context.length ? ["", "What is in the project (checked just now):", ...context.map((c) => `- ${c}`)] : []),
    "",
    "Rules:",
    '- The project is the current directory. Use paths relative to it, e.g. readFile({ "files": ["app/page.tsx"] }).',
    "- Read a file with readFile before changing it. Rewrite only the files these problems are in.",
    "- Do not restyle, rename or reorganise anything that is not part of a fix.",
    "- Do not install a package unless a problem above is a missing dependency, and then only that package.",
    "- Never delete app/layout.tsx, app/page.tsx or app/globals.css.",
    "- When you have made the fixes, call verifyApp. Your change is kept only if verification improves, so do not claim success - fix and verify.",
    "- When verifyApp reports OK, or you cannot make further progress, reply with exactly <repair_done>.",
  ].join("\n");
}

/**
 * The directories an unresolvable local import was reaching into, so the
 * agent sees what does exist there.
 *
 * "Cannot find module '@/components/ui/labels'" is a guessing game for a small
 * model - one went looking under /workspace - and no game at all once it is
 * told components/ui holds label.tsx.
 */
export function importLookupDirs(targets: Finding[]): string[] {
  const dirs = new Set<string>();
  for (const f of targets) {
    if (f.class !== "invalid-import") continue;
    const spec = /['"](@\/[^'"]+|\.{1,2}\/[^'"]+)['"]/.exec(`${f.message} ${f.evidence ?? ""}`)?.[1];
    if (!spec) continue;
    let path: string;
    if (spec.startsWith("@/")) path = spec.slice(2);
    else {
      const from = f.file?.includes("/") ? f.file.slice(0, f.file.lastIndexOf("/")) : "";
      const parts = `${from}/${spec}`.split("/");
      const out: string[] = [];
      let escapes = false;
      for (const p of parts) {
        if (!p || p === ".") continue;
        if (p !== "..") out.push(p);
        else if (out.length) out.pop();
        else escapes = true;
      }
      // An import that climbs out of the project is not ours to list.
      if (escapes) continue;
      path = out.join("/");
    }
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (dir && /^[\w./()[\]-]+$/.test(dir) && !dir.split("/").includes("..")) dirs.add(dir);
  }
  return [...dirs].slice(0, 4);
}
