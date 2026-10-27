import type { Browser } from "playwright";

/**
 * A headless browser in the Pixe server process, for looking at a sandbox's
 * page the way a visitor would.
 *
 * Playwright's own Chromium is tried first, then the Edge and Chrome already
 * installed on the machine. The bundled build is a separate download that can
 * fail - here the CDN timed out - and when it did, the visual critique loop and
 * the runtime check below silently stopped working, while every Windows machine
 * already has Edge.
 */
const CHANNELS = [undefined, "msedge", "chrome"] as const;

export async function launchBrowser(): Promise<Browser | null> {
  let chromium: typeof import("playwright").chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    return null;
  }
  for (const channel of CHANNELS) {
    try {
      return await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
    } catch {
      // Not installed; try the next one.
    }
  }
  return null;
}

export interface RouteRuntimeReport {
  route: string;
  /** Uncaught exceptions and unhandled rejections - always a bug in the page. */
  errors: string[];
  /** console.error output - usually a bug, occasionally noise the page cannot fix. */
  consoleErrors: string[];
  /** Set when the page never finished loading, so nothing was checked. */
  unchecked?: string;
}

// Generous: the dev server compiles client code on the first browser request,
// which the server-side curl before this never triggers, and on a busy machine
// that alone has taken over 30s.
const NAV_TIMEOUT_MS = 90_000;
const MAX_MESSAGE_CHARS = 400;

const dedupe = (items: string[]) =>
  [...new Set(items.map((m) => m.slice(0, MAX_MESSAGE_CHARS)))];

/**
 * Loads each route in a real browser and records what went wrong while it ran.
 *
 * verifyApp's other checks happen on the server - a type-check and an HTTP
 * status - so a page that returns 200 and then throws in an effect passed them
 * and reached the preview as Next's "Application error: a client-side
 * exception has occurred". `settleMs` is how long to let effects, timers and
 * intro animations run after load before deciding the page is quiet.
 *
 * Returns null when no browser could be launched, so callers fall back to the
 * checks they already had rather than failing on the missing tool.
 */
export async function findRuntimeErrors(
  baseUrl: string,
  routes: string[],
  settleMs: number,
): Promise<RouteRuntimeReport[] | null> {
  const browser = await launchBrowser();
  if (!browser) return null;

  const reports: RouteRuntimeReport[] = [];
  try {
    for (const route of routes) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      const consoleErrors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text());
      });

      let unchecked: string | undefined;
      try {
        await page.goto(new URL(route, baseUrl).href, {
          waitUntil: "load",
          timeout: NAV_TIMEOUT_MS,
        });
        await page.waitForTimeout(settleMs);
      } catch (e) {
        unchecked = (e as Error)?.message?.split("\n")[0] ?? "navigation failed";
      }

      reports.push({
        route,
        errors: dedupe(errors),
        consoleErrors: dedupe(consoleErrors),
        ...(unchecked ? { unchecked } : {}),
      });
      await page.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return reports;
}
