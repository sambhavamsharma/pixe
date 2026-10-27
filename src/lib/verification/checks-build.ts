import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { childEnv, failedToStart, SPAWN_RETRY_DELAYS_MS } from "@/lib/child-env";
import { killProcessTree } from "@/lib/process-tree";

import { skipped, timed, type VerifyTarget } from "./context";
import type { CheckResult } from "./types";

/**
 * The production build, run in a disposable copy of the workspace.
 *
 * `next dev` and `next build` disagree more than they should: dev compiles
 * pages lazily and forgives things a production build rejects (a server
 * component importing a client-only module, a page that cannot be statically
 * generated, an ESLint-free type error in a file no route has visited yet). A
 * site that only ever ran under `next dev` has not been shown to build.
 *
 * Never in the workspace itself. The dev server is serving out of its .next
 * directory, and a build writing the same directory underneath it corrupts the
 * preview for reasons nothing in the preview's log explains.
 */

const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
const SKIP = new Set(["node_modules", ".next", ".git", ".turbo", ".vercel"]);
const SKIP_FILE = /^(dev-server\.log|\.pixe-built)$/;

/** Copies a workspace for a build, sharing node_modules through a junction. */
async function copyWorkspace(from: string, to: string): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  await fs.cp(from, to, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(from, src);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (parts.some((p) => SKIP.has(p))) return false;
      return !SKIP_FILE.test(parts[parts.length - 1]);
    },
  });
}

/**
 * Removes a build copy without ever following its node_modules link.
 *
 * The link points at the shared template's packages. Unlinking it first means
 * the recursive delete that follows has nothing to follow, whatever the
 * platform's rules about junctions turn out to be.
 */
export async function removeBuildCopy(dir: string): Promise<void> {
  const link = path.join(dir, "node_modules");
  try {
    const st = await fs.lstat(link);
    if (st.isSymbolicLink()) await fs.unlink(link);
    else if (st.isDirectory()) {
      // Not a link we made; refuse to delete what may be someone's packages.
      throw new Error(`refusing to remove ${dir}: its node_modules is a real directory`);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}

/*
 * --no-lint, because the copy sits inside Pixe's own repository: ESLint walks
 * up from it, finds Pixe's eslint.config.mjs and Pixe's node_modules, and
 * fails the build on Pixe's rules applied to vendored shadcn files. A
 * downloaded project has no ESLint setup at all, so Next skips linting there;
 * this does the same. Types are still checked - by next build, and by the
 * separate tsc check.
 *
 * In the platform's own shell, not Git Bash: under MSYS bash the build's
 * processes lose their Windows parent links, and a timed-out build could not
 * be stopped (see src/lib/process-tree.ts).
 */
function runBuild(cwd: string): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn("npx next build --no-lint", {
      shell: true,
      cwd,
      env: childEnv({ NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" }),
      windowsHide: true,
    });
    let output = "";
    const append = (d: Buffer) => {
      output += d.toString();
      if (output.length > 400_000) output = output.slice(-200_000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      // The whole tree: killing the shell alone leaves next build running.
      killProcessTree(child.pid);
      resolve({ code: null, output, timedOut: true });
    }, BUILD_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, output: output + `\n${e.message}`, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut: false });
    });
  });
}

export async function checkProductionBuild(
  target: VerifyTarget,
  runId: string,
): Promise<CheckResult> {
  const base = { id: "build", category: "build" as const, name: "Production build (next build)", severity: "blocking" as const };
  if (!target.dirs) {
    // Recorded as a warning-level skip, so a cloud build cannot read as fully verified.
    return skipped({ ...base, severity: "warning" }, "The isolated production build only runs for local sandboxes");
  }

  return timed(base, async () => {
    const root = path.join(path.dirname(target.dirs!.workspace), "..", "verify");
    const copy = path.join(root, `${path.basename(target.dirs!.workspace)}-${runId.slice(-8)}`);
    await removeBuildCopy(copy).catch(() => {});
    try {
      await copyWorkspace(target.dirs!.workspace, copy);
      await fs.symlink(path.join(target.dirs!.template, "node_modules"), path.join(copy, "node_modules"), "junction");

      // Retried only when the build process could not be started at all.
      let r = await runBuild(copy);
      for (const delay of SPAWN_RETRY_DELAYS_MS) {
        if (!failedToStart(r.code, r.output, "")) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
        r = await runBuild(copy);
      }
      if (failedToStart(r.code, r.output, "")) {
        return { status: "error", message: "next build could not be started: the system could not create the process (0xC0000142)" };
      }
      if (r.timedOut) {
        return { status: "error", message: `next build did not finish within ${BUILD_TIMEOUT_MS / 60_000} minutes`, evidence: [{ kind: "log", text: r.output }] };
      }
      if (r.code === 0) {
        const routes = (r.output.match(/^[├└┌]\s+[○ƒλ●◐]\s+\S+/gm) ?? []).length;
        return { status: "passed", message: `next build succeeded${routes ? ` (${routes} route(s))` : ""}` };
      }
      // A build that could not reach the network for its fonts is not a code failure.
      if (/Failed to fetch font|fonts\.googleapis\.com|getaddrinfo ENOTFOUND/i.test(r.output) && !/Type error|Module not found|Failed to compile/i.test(r.output)) {
        return { status: "error", message: "next build could not download web fonts (no network)", evidence: [{ kind: "log", text: r.output }] };
      }
      const headline =
        r.output.split(/\r?\n/).find((l) => /Type error|Module not found|Failed to compile|Error:/.test(l))?.trim() ??
        `next build exited with ${r.code}`;
      return { status: "failed", message: headline.slice(0, 300), evidence: [{ kind: "log", text: r.output }] };
    } finally {
      await removeBuildCopy(copy).catch((e) => console.warn("[verify] could not remove build copy:", (e as Error).message));
    }
  });
}
