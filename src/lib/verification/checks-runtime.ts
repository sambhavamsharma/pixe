import { routesFromFiles } from "@/lib/routes";

import { didNotRun, runCommand, skipped, timed, type VerifyTarget } from "./context";
import type { CheckResult } from "./types";

/**
 * Checks against the running dev server: is it up, and does every page the
 * project defines answer 200.
 *
 * Requests are made from inside the sandbox with curl, as the build agents'
 * own verification always has, so the same check works for a local workspace
 * and a cloud container where only the sandbox can reach its own port.
 */

const LOG_TAIL_CHARS = 1_500;

export interface DiscoveredRoutes {
  /** Static routes, "/" first. */
  routes: string[];
  /** Dynamic page files, which need a parameter to visit. */
  dynamic: string[];
}

/**
 * Every page the project defines.
 *
 * From the recorded files (which understand route groups), plus whatever is on
 * disk under app/ - a page made with the terminal never passed through the
 * write tool, and a check that only knew recorded files would never visit it.
 */
export async function discoverRoutes(target: VerifyTarget): Promise<DiscoveredRoutes> {
  const onDisk = await runCommand(
    target.sandbox,
    `cd /home/user && find app -name 'page.tsx' -not -path '*/node_modules/*' 2>/dev/null; true`,
  );
  const diskFiles = Object.fromEntries(
    onDisk.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((f) => [f, ""]),
  );
  const all = { ...diskFiles, ...target.files };
  const routes = routesFromFiles(all).map((r) => r.path);
  if (!routes.includes("/")) routes.unshift("/");

  const dynamic = Object.keys(all).filter(
    (f) => /(?:^|\/)app\/.*\[[^\]]+\].*\/page\.tsx$/.test(f.replace(/\\/g, "/")),
  );
  return { routes, dynamic: [...new Set(dynamic)] };
}

/** The HTTP status a path answers with, from inside the sandbox; null when nothing answered. */
export async function statusOf(target: VerifyTarget, route: string): Promise<number | null> {
  return (await responseOf(target, route)).status;
}

/** Status and, for a redirect, where it points. */
export async function responseOf(target: VerifyTarget, route: string): Promise<{ status: number | null; location: string | null }> {
  const r = await runCommand(
    target.sandbox,
    `curl -s -o /dev/null -m 120 -w "%{http_code} %{redirect_url}" http://localhost:${target.sandbox.internalPort}${route}; true`,
  );
  // curl never started: that says nothing about the server, so the check errors.
  if (didNotRun(r)) throw new Error(r.spawnError ?? `the request could not be made (exit ${r.exitCode})`);
  const [codeText, location] = (r.stdout || "").trim().split(/\s+/, 2);
  const code = Number(codeText);
  return { status: Number.isFinite(code) && code > 0 ? code : null, location: location || null };
}

export async function checkServer(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "server", category: "runtime", name: "Dev server responds", severity: "blocking" },
    async () => {
      const status = await statusOf(target, "/");
      if (status !== null) return { status: "passed", message: `The server answered ${status}` };
      const log = (await target.readServerLog?.(LOG_TAIL_CHARS)) ?? "";
      return {
        status: "failed",
        message: "The dev server did not respond at all",
        evidence: log ? [{ kind: "log", text: log }] : undefined,
      };
    },
  );
}

/** One check per static route; dynamic routes are recorded as not checked, with why. */
export async function checkRoutes(
  target: VerifyTarget,
  discovered: DiscoveredRoutes,
  serverUp: boolean,
): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const route of discovered.routes) {
    const base = { id: `route:${route}`, category: "route" as const, name: `${route} renders`, severity: "blocking" as const, route };
    if (!serverUp) {
      out.push(skipped(base, "The dev server could not be checked, or is not responding"));
      continue;
    }
    out.push(
      await timed(base, async () => {
        const { status, location } = await responseOf(target, route);
        if (status === 200) return { status: "passed", message: `${route} returned 200` };
        /*
         * A redirect is the page working, not failing: a private page sends a
         * signed-out visitor to sign in. Where it points is reported, and the
         * browser checks then load what it redirects to.
         */
        if (status !== null && status >= 300 && status < 400 && location) {
          const to = (() => {
            try {
              return new URL(location).pathname;
            } catch {
              return location;
            }
          })();
          return { status: "passed", message: `${route} redirects (${status}) to ${to}` };
        }
        // The status alone says nothing about what to change; the dev server
        // log holds the actual compile error.
        const log = (await target.readServerLog?.(LOG_TAIL_CHARS)) ?? "";
        return {
          status: "failed",
          message: `${route} returned ${status ?? "no response"}`,
          evidence: [
            { kind: "http", text: `GET ${route} -> ${status ?? "no response"}` },
            ...(log ? [{ kind: "log" as const, text: log }] : []),
          ],
        };
      }),
    );
  }

  for (const file of discovered.dynamic) {
    out.push(
      skipped(
        {
          id: `route:${file}`,
          category: "route",
          name: `${file} (dynamic)`,
          // Not a gap in the build: a dynamic page has no URL without data.
          // Acceptance checks visit real ones once they create a record.
          severity: "info",
        },
        "Needs a real parameter to visit; covered by acceptance checks when the spec creates records",
      ),
    );
  }
  return out;
}
