import { randomUUID } from "node:crypto";

import { buildReport } from "./aggregate";
import { runAcceptanceChecks } from "./checks-acceptance";
import { runBrowserChecks } from "./checks-browser";
import { checkProductionBuild } from "./checks-build";
import { checkRoutes, checkServer, discoverRoutes } from "./checks-runtime";
import {
  checkConfig,
  checkDependencies,
  checkEnv,
  checkLocalImports,
  checkPage,
  checkSpecCoverage,
  checkStylesheet,
  checkTypescript,
} from "./checks-static";
import { checkAppSpecConsistency } from "./checks-spec";
import { skipped, type VerifyTarget } from "./context";
import type { CheckResult, RepairAttemptSummary, VerificationMode, VerificationReport } from "./types";

/**
 * One entry point for every kind of verification.
 *
 *   quick    - what a build agent calls between edits: the page invariants,
 *              the compiler, imports, every route, and a browser load of each.
 *   targeted - after a repair: whatever was failing, plus that same quick
 *              subset as a regression guard, so a fix that breaks another
 *              page is caught without paying for the whole suite.
 *   full     - before a build is called done, and before export: all of the
 *              above plus dependencies, configuration, environment, links,
 *              forms, accessibility, the production build and the app's own
 *              acceptance tests.
 *
 * Checks that depend on an earlier one are recorded as skipped with that
 * reason rather than run pointlessly: there is no use loading /about in a
 * browser while the dev server is not answering at all.
 */

export interface VerifyOptions {
  mode: VerificationMode;
  /** For `targeted`: check ids (or id prefixes ending in ":") to re-run. */
  only?: string[];
  runId?: string;
  /** Reported as each stage starts, for the activity feed. */
  onStage?: (label: string) => void | Promise<void>;
  repairAttempts?: RepairAttemptSummary[];
  /** Checked between stages; a stopped run throws VerificationCancelled. */
  isCancelled?: () => boolean;
}

/** Thrown when a verification was asked to stop - its partial result describes nothing. */
export class VerificationCancelled extends Error {
  constructor() {
    super("Verification stopped");
    this.name = "VerificationCancelled";
  }
}

/** Which optional groups a targeted run needs, from the ids it was asked about. */
export function groupsFor(only: string[] = []): {
  extendedBrowser: boolean;
  build: boolean;
  acceptance: boolean;
  dependencies: boolean;
  config: boolean;
  env: boolean;
} {
  const has = (p: RegExp) => only.some((id) => p.test(id));
  return {
    extendedBrowser: has(/^(links|a11y|forms|screenshot):/),
    build: has(/^build$/),
    acceptance: has(/^acceptance:/),
    dependencies: has(/^dependencies$/),
    config: has(/^config/),
    env: has(/^env$/),
  };
}

export async function runVerification(
  target: VerifyTarget,
  opts: VerifyOptions,
): Promise<VerificationReport> {
  const startedAt = new Date();
  const runId = opts.runId ?? randomUUID();
  const full = opts.mode === "full";
  const groups = full
    ? { extendedBrowser: true, build: true, acceptance: true, dependencies: true, config: true, env: true }
    : opts.mode === "targeted"
      ? groupsFor(opts.only)
      : { extendedBrowser: false, build: false, acceptance: false, dependencies: false, config: false, env: false };

  const stage = async (label: string) => {
    if (opts.isCancelled?.()) throw new VerificationCancelled();
    try {
      await opts.onStage?.(label);
    } catch {
      // A progress note is never worth failing verification over.
    }
  };

  const checks: CheckResult[] = [];

  await stage("Checking the project files");
  checks.push(...(await checkPage(target)));
  checks.push(await checkStylesheet(target));
  if (groups.config) checks.push(await checkConfig(target));
  if (groups.dependencies) checks.push(await checkDependencies(target));
  if (groups.env) checks.push(await checkEnv(target));
  checks.push(await checkLocalImports(target));
  if (target.prescriptiveSpec) checks.push(await checkSpecCoverage(target));
  if (target.appSpec && (full || opts.mode === "quick" || (opts.only ?? []).some((id) => id.startsWith("spec:")))) {
    checks.push(...checkAppSpecConsistency(target.appSpec, target.files));
  }

  await stage("Type-checking");
  checks.push(await checkTypescript(target));

  /*
   * The production build runs in its own copy of the project (see
   * checks-build.ts), so nothing below can disturb it, and it only needs the
   * static checks to be clean. Started here and collected at the end, it
   * overlaps the page, browser and acceptance checks instead of adding its
   * 70-100 s after them.
   */
  const staticBlockedEarly = () =>
    checks.some(
      (c) => c.severity === "blocking" && c.status === "failed" && (c.category === "static" || c.category === "spec"),
    );
  let build: Promise<CheckResult> | null = null;
  if (groups.build && !staticBlockedEarly()) {
    await stage("Starting the production build alongside the page checks");
    build = checkProductionBuild(target, runId);
    // Collected below; a stop in between must not leave an unhandled rejection.
    build.catch(() => {});
  }

  await stage("Checking every page renders");
  const server = await checkServer(target);
  checks.push(server);
  const discovered = await discoverRoutes(target);
  const routeChecks = await checkRoutes(target, discovered, server.status === "passed");
  checks.push(...routeChecks);

  const renderable = routeChecks
    .filter((c) => c.status === "passed" && c.route)
    .map((c) => c.route as string);
  const staticBlocked = checks.some(
    (c) => c.severity === "blocking" && c.status === "failed" && (c.category === "static" || c.category === "spec"),
  );

  /*
   * The browser only gets pages that rendered, and only once nothing static is
   * blocking. Loading a page that 500s tells the browser check nothing the
   * route check did not; loading every page while the type check fails costs a
   * minute of compile per page to learn what tsc already said.
   */
  if (renderable.length && !staticBlocked) {
    await stage(groups.extendedBrowser ? "Testing pages in a browser (links, forms, accessibility)" : "Loading pages in a browser");
    checks.push(...(await runBrowserChecks(target, { routes: renderable, extended: groups.extendedBrowser })));
  } else {
    const reason = !renderable.length ? "No page rendered, so there was nothing to load" : "Blocked by failing static checks";
    for (const route of discovered.routes) {
      checks.push(skipped({ id: `runtime:${route}`, category: "browser", name: `${route} runs without throwing`, severity: "blocking", route }, reason));
    }
  }

  if (groups.acceptance && target.appSpec?.kind === "fullstack") {
    if (server.status === "passed" && !staticBlocked) {
      await stage("Running the app's acceptance tests");
      checks.push(...(await runAcceptanceChecks(target)));
    } else {
      checks.push(skipped({ id: "acceptance:all", category: "functional", name: "Acceptance tests", severity: "blocking" }, "The app is not serving, so its behaviour could not be tested"));
    }
  }

  if (groups.build) {
    if (build) {
      await stage("Waiting for the production build");
      checks.push(await build);
    } else if (!staticBlocked) {
      await stage("Running the production build");
      checks.push(await checkProductionBuild(target, runId));
    } else {
      checks.push(skipped({ id: "build", category: "build", name: "Production build (next build)", severity: "blocking" }, "Blocked by failing static checks"));
    }
  }

  return buildReport({
    runId,
    projectId: target.projectId,
    mode: opts.mode,
    startedAt,
    checks,
    repairAttempts: opts.repairAttempts,
  });
}
