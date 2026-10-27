import type { Browser, Page, Request as PwRequest, Response as PwResponse } from "playwright";

import { launchBrowser } from "@/lib/browser";

import { skipped, type VerifyTarget } from "./context";
import type { CheckResult, Evidence } from "./types";

/**
 * Checks that need a real browser: what a visitor's browser actually sees.
 *
 * A page can compile, return 200 and still throw in an effect, fail to load a
 * chunk, request an image that 404s, link to a page that does not exist, crash
 * when its form is submitted, or be unusable without a mouse. None of that is
 * visible to tsc or curl.
 *
 * One browser per run and one page load per route: each load collects the
 * runtime errors, console errors and failed requests together, and the full
 * suite reuses the same loaded page for links, forms and accessibility.
 */

const NAV_TIMEOUT_MS = 90_000;
const MAX_MESSAGE_CHARS = 400;
const MAX_LINKS_PER_PAGE = 25;
const MAX_FORMS_PER_PAGE = 2;

/** Requests the dev server makes for itself, which are not the site's. */
const DEV_NOISE = /\/_next\/webpack-hmr|__nextjs_original-stack-frame|__nextjs_source-map|\/_next\/static\/development\/|\.hot-update\./;

/** Console lines that are the framework talking, not the page failing. */
const CONSOLE_NOISE = /Download the React DevTools|\[HMR\]|\[Fast Refresh\]|webpack-hmr|WebSocket connection to .*_next/i;

export interface BrowserCheckOptions {
  routes: string[];
  /** Also run links, forms, accessibility and a screenshot. */
  extended: boolean;
}

interface RouteObservation {
  route: string;
  errors: string[];
  consoleErrors: string[];
  failedRequests: { url: string; status: number | string; type: string }[];
  unchecked?: string;
}

const clip = (s: string) => (s.length > MAX_MESSAGE_CHARS ? s.slice(0, MAX_MESSAGE_CHARS) + "…" : s);
const dedupe = (items: string[]) => [...new Set(items.map(clip))];

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

/**
 * Loads a route and records everything that went wrong while it ran.
 *
 * Leaves the page open so the extended checks can inspect what loaded rather
 * than paying for a second compile-and-load of the same route.
 */
async function observeRoute(
  browser: Browser,
  target: VerifyTarget,
  route: string,
): Promise<{ page: Page; obs: RouteObservation }> {
  // A context per page: axe refuses pages opened with browser.newPage().
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const obs: RouteObservation = { route, errors: [], consoleErrors: [], failedRequests: [] };

  page.on("pageerror", (e) => obs.errors.push(e.stack ? `${e.message}\n${e.stack.split("\n").slice(1, 6).join("\n")}` : e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !CONSOLE_NOISE.test(m.text())) obs.consoleErrors.push(m.text());
  });
  page.on("response", (res: PwResponse) => {
    const url = res.url();
    if (!sameOrigin(url, target.previewUrl) || DEV_NOISE.test(url)) return;
    if (res.status() >= 400) {
      obs.failedRequests.push({ url, status: res.status(), type: res.request().resourceType() });
    }
  });
  page.on("requestfailed", (req: PwRequest) => {
    const url = req.url();
    if (!sameOrigin(url, target.previewUrl) || DEV_NOISE.test(url)) return;
    const reason = req.failure()?.errorText ?? "failed";
    // Aborted by navigation or by the form check's own blocking: not the site's fault.
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/.test(reason)) return;
    obs.failedRequests.push({ url, status: reason, type: req.resourceType() });
  });

  try {
    await page.goto(new URL(route, target.previewUrl).href, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
    await page.waitForTimeout(target.settleMs);
  } catch (e) {
    obs.unchecked = (e as Error)?.message?.split("\n")[0] ?? "navigation failed";
  }
  return { page, obs };
}

function runtimeChecks(obs: RouteObservation, durationMs: number): CheckResult[] {
  const route = obs.route;
  if (obs.unchecked) {
    // The page never finished loading, so nothing about it is known.
    return [
      {
        id: `runtime:${route}`,
        category: "browser",
        name: `${route} runs in a browser`,
        status: "error",
        severity: "blocking",
        message: `The page did not finish loading: ${obs.unchecked}`,
        route,
        repairable: false,
        durationMs,
      },
    ];
  }

  const errors = dedupe(obs.errors);
  const consoleErrors = dedupe(obs.consoleErrors);
  // A chunk or stylesheet that fails to load breaks the page; an image does not.
  const fatalRequests = obs.failedRequests.filter((r) => r.type === "script" || r.type === "stylesheet");
  const requestLines = obs.failedRequests.map((r) => `${r.status} ${r.type} ${r.url}`);

  return [
    {
      id: `runtime:${route}`,
      category: "browser",
      name: `${route} runs without throwing`,
      status: errors.length ? "failed" : "passed",
      severity: "blocking",
      message: errors.length
        ? `${route} threw in the browser: ${errors[0].split("\n")[0]}`
        : `${route} ran in a browser without throwing`,
      route,
      ...(errors.length ? { evidence: [{ kind: "stack" as const, text: errors.join("\n\n") }] } : {}),
      repairable: true,
      durationMs,
    },
    {
      id: `console:${route}`,
      category: "browser",
      name: `${route} logs no console errors`,
      status: consoleErrors.length ? "failed" : "passed",
      severity: "warning",
      message: consoleErrors.length
        ? `${consoleErrors.length} console error(s): ${consoleErrors[0].split("\n")[0]}`
        : "No console errors",
      route,
      ...(consoleErrors.length ? { evidence: [{ kind: "browser" as const, text: consoleErrors.slice(0, 8).join("\n") }] } : {}),
      repairable: true,
      durationMs: 0,
    },
    {
      id: `requests:${route}`,
      category: "browser",
      name: `${route} loads all its assets`,
      status: obs.failedRequests.length ? "failed" : "passed",
      severity: fatalRequests.length ? "blocking" : "warning",
      message: obs.failedRequests.length
        ? `${obs.failedRequests.length} request(s) failed: ${requestLines[0]}`
        : "Every same-origin request succeeded",
      route,
      ...(requestLines.length ? { evidence: [{ kind: "http" as const, text: requestLines.slice(0, 15).join("\n") }] } : {}),
      repairable: true,
      durationMs: 0,
    },
  ];
}

/** Internal links on the loaded page, checked by fetching each one. */
async function linkCheck(page: Page, target: VerifyTarget, route: string): Promise<CheckResult> {
  const started = Date.now();
  const base = { id: `links:${route}`, category: "browser" as const, name: `${route} links resolve`, severity: "warning" as const, route };
  try {
    const hrefs: string[] = await page.$$eval("a[href]", (as) =>
      as.map((a) => (a as HTMLAnchorElement).href).filter(Boolean),
    );
    const internal = [
      ...new Set(
        hrefs
          .filter((h) => sameOrigin(h, target.previewUrl))
          .map((h) => {
            const u = new URL(h);
            return u.pathname + u.search;
          }),
      ),
    ].slice(0, MAX_LINKS_PER_PAGE);

    if (!internal.length) {
      return { ...base, severity: "info", status: "skipped", message: "No internal links on this page", skippedReason: "no internal links", repairable: false, durationMs: Date.now() - started };
    }

    const broken: string[] = [];
    for (const href of internal) {
      try {
        const res = await fetch(new URL(href, target.previewUrl), { redirect: "manual", signal: AbortSignal.timeout(60_000) });
        if (res.status >= 400) broken.push(`${href} -> ${res.status}`);
      } catch (e) {
        broken.push(`${href} -> ${(e as Error).message}`);
      }
    }
    return {
      ...base,
      status: broken.length ? "failed" : "passed",
      message: broken.length
        ? `${broken.length} of ${internal.length} internal link(s) are broken: ${broken[0]}`
        : `All ${internal.length} internal link(s) resolve`,
      ...(broken.length ? { evidence: [{ kind: "http" as const, text: broken.join("\n") }] } : {}),
      repairable: true,
      durationMs: Date.now() - started,
    };
  } catch (e) {
    return { ...base, status: "error", message: `Could not check links: ${(e as Error).message}`, repairable: false, durationMs: Date.now() - started };
  }
}

/**
 * Accessibility, with axe-core.
 *
 * Automated checks find a real subset of problems - missing names and labels,
 * contrast, landmark and heading structure - and say nothing about the rest,
 * so a pass here is reported as "no automatically detectable violations",
 * never as accessible.
 */
async function accessibilityCheck(page: Page, route: string): Promise<CheckResult> {
  const started = Date.now();
  const base = { id: `a11y:${route}`, category: "accessibility" as const, name: `${route} accessibility (automated)`, severity: "warning" as const, route };
  let AxeBuilder: typeof import("@axe-core/playwright").default;
  try {
    ({ default: AxeBuilder } = await import("@axe-core/playwright"));
  } catch (e) {
    return { ...base, status: "error", message: `axe-core is not available: ${(e as Error).message}`, repairable: false, durationMs: 0 };
  }
  try {
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      // The dev server's own overlay is not part of the site.
      .exclude("nextjs-portal")
      .analyze();
    const serious = result.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
    const lines = result.violations.map(
      (v) =>
        `${v.impact ?? "unknown"} ${v.id}: ${v.help} (${v.nodes.length} element(s): ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join(", ")})`,
    );
    return {
      ...base,
      status: serious.length ? "failed" : "passed",
      message: serious.length
        ? `${serious.length} serious or critical violation(s): ${serious[0].help}`
        : result.violations.length
          ? `No serious violations detected (${result.violations.length} moderate or minor)`
          : "No automatically detectable violations",
      ...(lines.length ? { evidence: [{ kind: "browser" as const, text: lines.slice(0, 12).join("\n") }] } : {}),
      repairable: serious.length > 0,
      durationMs: Date.now() - started,
    };
  } catch (e) {
    return { ...base, status: "error", message: `axe could not analyse the page: ${(e as Error).message}`, repairable: false, durationMs: Date.now() - started };
  }
}

/** Values a generic form test types, by input type. */
function sampleValue(type: string, name: string): string {
  const n = name.toLowerCase();
  if (type === "email" || n.includes("email")) return "pixe.test@example.com";
  if (type === "url" || n.includes("url") || n.includes("website")) return "https://example.com";
  if (type === "tel" || n.includes("phone")) return "+1 555 0100";
  if (type === "number" || type === "range") return "3";
  if (type === "date") return "2026-01-15";
  if (type === "password") return "Pixe-test-password-1";
  return "Pixe test";
}

/**
 * Generic form smoke test - deliberately not a feature test.
 *
 * Submits each form empty (when it declares required fields) and then filled
 * with plausible values, and fails only on what is unambiguous for any form:
 * the page throwing, the server answering 5xx, or a form that declares
 * required fields accepting none of them. Whether the form did what it was for
 * is the acceptance checks' job, which know what each form is meant to do.
 *
 * Requests to other origins are blocked for the duration, so testing a
 * newsletter form never posts to a real newsletter service.
 */
async function formCheck(page: Page, target: VerifyTarget, route: string): Promise<CheckResult> {
  const started = Date.now();
  const base = { id: `forms:${route}`, category: "functional" as const, name: `${route} forms submit safely`, severity: "warning" as const, route };
  try {
    const formCount = await page.locator("form").count();
    if (!formCount) {
      return { ...base, severity: "info", status: "skipped", message: "No forms on this page", skippedReason: "no forms", repairable: false, durationMs: 0 };
    }

    await page.route("**/*", (r) =>
      sameOrigin(r.request().url(), target.previewUrl) || r.request().method() === "GET"
        ? r.continue()
        : r.abort("blockedbyclient"),
    );

    const problems: string[] = [];
    const notes: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("response", (res) => {
      if (sameOrigin(res.url(), target.previewUrl) && res.status() >= 500) serverErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    });

    // Where the route actually landed - a private page redirects to sign-in,
    // and that page's form is the one being tested.
    const url = page.url();
    for (let i = 0; i < Math.min(formCount, MAX_FORMS_PER_PAGE); i += 1) {
      if (page.url() !== url) await page.goto(url, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
      const form = page.locator("form").nth(i);
      const requiredCount = await form.locator("[required], [aria-required='true']").count();

      // Empty submission, when the form says what it requires.
      if (requiredCount > 0) {
        const before = { errors: pageErrors.length, server: serverErrors.length };
        await form.evaluate((f) => {
          for (const el of Array.from(f.querySelectorAll("input, textarea"))) {
            const input = el as HTMLInputElement;
            if (input.type !== "hidden" && input.type !== "checkbox" && input.type !== "radio") input.value = "";
          }
          (f as HTMLFormElement).requestSubmit();
        }).catch(() => {});
        await page.waitForTimeout(800);
        // Navigating away on an empty submission means it was accepted.
        const blocked =
          page.url() === url &&
          (await form
            .evaluate((f) => !(f as HTMLFormElement).checkValidity() || !!f.querySelector("[aria-invalid='true'], [role='alert']"))
            .catch(() => false));
        if (pageErrors.length > before.errors) problems.push(`form ${i + 1}: submitting it empty threw: ${pageErrors.at(-1)}`);
        else if (serverErrors.length > before.server) problems.push(`form ${i + 1}: submitting it empty caused ${serverErrors.at(-1)}`);
        else if (!blocked) problems.push(`form ${i + 1}: declares ${requiredCount} required field(s) but accepted an empty submission`);
        else notes.push(`form ${i + 1}: rejected an empty submission`);
        if (page.url() !== url) await page.goto(url, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
      }

      // Filled submission.
      const filledForm = page.locator("form").nth(i);
      const fields = filledForm.locator("input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea");
      const n = await fields.count();
      for (let j = 0; j < n; j += 1) {
        const field = fields.nth(j);
        if (!(await field.isEditable().catch(() => false))) continue;
        const type = (await field.getAttribute("type")) ?? "text";
        const name = (await field.getAttribute("name")) ?? (await field.getAttribute("id")) ?? "";
        await field.fill(sampleValue(type, name)).catch(() => {});
      }
      const selects = filledForm.locator("select");
      for (let j = 0; j < (await selects.count()); j += 1) {
        await selects.nth(j).selectOption({ index: 1 }).catch(() => selects.nth(j).selectOption({ index: 0 }).catch(() => {}));
      }
      const before = { errors: pageErrors.length, server: serverErrors.length };
      await filledForm.evaluate((f) => (f as HTMLFormElement).requestSubmit()).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(500);
      if (pageErrors.length > before.errors) problems.push(`form ${i + 1}: submitting it filled threw: ${pageErrors.at(-1)}`);
      else if (serverErrors.length > before.server) problems.push(`form ${i + 1}: submitting it filled caused ${serverErrors.at(-1)}`);
      else notes.push(`form ${i + 1}: submitted filled without errors`);
    }

    await page.unroute("**/*").catch(() => {});
    return {
      ...base,
      status: problems.length ? "failed" : "passed",
      message: problems.length ? problems[0] : `${Math.min(formCount, MAX_FORMS_PER_PAGE)} form(s) submitted without errors (smoke test only)`,
      evidence: [{ kind: "browser", text: [...problems, ...notes].join("\n") }],
      repairable: problems.length > 0,
      durationMs: Date.now() - started,
    };
  } catch (e) {
    return { ...base, status: "error", message: `Could not test forms: ${(e as Error).message}`, repairable: false, durationMs: Date.now() - started };
  }
}

/**
 * Runs the browser checks for every route.
 *
 * When no browser can be launched every check is recorded as an error with
 * that reason - not skipped quietly, and certainly not passed.
 */
export async function runBrowserChecks(
  target: VerifyTarget,
  opts: BrowserCheckOptions,
): Promise<CheckResult[]> {
  const browser = await launchBrowser();
  if (!browser) {
    return opts.routes.map((route) => ({
      id: `runtime:${route}`,
      category: "browser" as const,
      name: `${route} runs in a browser`,
      status: "error" as const,
      severity: "blocking" as const,
      message: "No headless browser could be launched (Playwright Chromium, Edge and Chrome all failed)",
      route,
      repairable: false,
      durationMs: 0,
    }));
  }

  const out: CheckResult[] = [];
  try {
    for (const route of opts.routes) {
      const started = Date.now();
      const { page, obs } = await observeRoute(browser, target, route);
      out.push(...runtimeChecks(obs, Date.now() - started));

      if (opts.extended) {
        if (obs.unchecked) {
          for (const kind of ["links", "a11y", "forms"] as const) {
            out.push(skipped({ id: `${kind}:${route}`, category: kind === "a11y" ? "accessibility" : "browser", name: `${route} ${kind}`, severity: "warning", route }, "The page did not load"));
          }
        } else {
          if (route === "/" && target.saveScreenshot) {
            const png = await page.screenshot({ type: "png" }).catch(() => null);
            const name = png ? await target.saveScreenshot(png, route) : null;
            if (name) {
              out.push({
                id: "screenshot:/",
                category: "visual",
                name: "Home page screenshot",
                status: "passed",
                severity: "info",
                message: "Captured for the report",
                route: "/",
                evidence: [{ kind: "screenshot", text: name } satisfies Evidence],
                repairable: false,
                durationMs: 0,
              });
            }
          }
          out.push(await accessibilityCheck(page, route));
          out.push(await linkCheck(page, target, route));
          out.push(await formCheck(page, target, route));
        }
      }
      await page.context().close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return out;
}
