/**
 * Screenshot capture for the Visual Critique Loop.
 *
 * No sandbox (E2B or local) has a browser installed, and modifying the E2B
 * Docker template to add one would mean rebuilding/publishing it via E2B's
 * CLI - a brittle, live external dependency to lean on for every deploy.
 * Instead this launches a headless browser from the Pixe server process
 * itself, pointed at the sandbox's already-public URL - works identically
 * whether that URL is an E2B public host or SANDBOX_PROVIDER=local's
 * localhost, since either way it's just an HTTP(S) address to navigate to.
 *
 * This is the single highest-risk new dependency in the Taste Engine: a real
 * headless-Chromium install (~150-300MB), fine on a long-lived dev/self-hosted
 * process but unsupported on most serverless deploy targets. Fully isolated
 * behind a try/catch and the ENABLE_VISUAL_CRITIQUE flag so it can be turned
 * off wholesale without touching anything else.
 */

import { launchBrowser } from "@/lib/browser";

const VIEWPORT = { width: 1440, height: 900 };
const NAV_TIMEOUT_MS = 20_000;

export async function captureScreenshot(url: string): Promise<Buffer | null> {
  let browser: import("playwright").Browser | null = null;
  try {
    browser = await launchBrowser();
    if (!browser) {
      console.warn("[visual-critique] no headless browser available");
      return null;
    }
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.goto(url, { waitUntil: "networkidle", timeout: NAV_TIMEOUT_MS });
    return await page.screenshot({ type: "png" });
  } catch (e) {
    console.warn("[visual-critique] screenshot capture failed:", (e as Error)?.message);
    return null;
  } finally {
    await browser?.close().catch(() => {});
  }
}
