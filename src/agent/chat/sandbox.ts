import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { projectDataDir } from "@/lib/data-files";

import { DATA_HELPERS, NO_NETWORK_PRELOAD } from "./sandbox-helpers";

/**
 * Runs analysis code the data analyst wrote, in a separate Node process that
 * can touch nothing but the data and its own output folder.
 *
 *   --permission                 Node's permission model (stable in 24): no file
 *                                access beyond what is allowed below, no child
 *                                processes, no worker threads, no native addons.
 *   --allow-fs-read  <project>   the project's data and this run's folder.
 *   --allow-fs-write <run>/out   charts and anything the script saves.
 *   --require nonet.cjs          the network, which the permission model does
 *                                not cover in Node 24, replaced by functions
 *                                that throw (sandbox-helpers.ts).
 *   env                          nothing of Pixe's: no DATABASE_URL, no keys -
 *                                only the two folder paths and what Windows
 *                                needs to start a process (T17).
 *
 * The code is model-written and the data is the user's, which may carry text
 * written to steer a model; so the sandbox, not the prompt, is what limits
 * what such text could make the code do. Time and output are bounded too.
 */

export interface SandboxRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Charts the run drew (PIXE_CHART lines), by file name. */
  charts: string[];
  /** The figures it reported with result() (the last PIXE_RESULT line), or null. */
  result: Record<string, unknown> | null;
  ms: number;
}

const MAX_OUTPUT = 200_000;
const TIMEOUT_MS = Number(process.env.PIXE_SANDBOX_TIMEOUT_MS ?? 30_000);

/** A fresh folder for one analysis: runs/<runKey>/, with the helpers in it. */
export function prepareRunDir(projectId: string, runKey: string): { runDir: string; outDir: string; dataDir: string } {
  const root = projectDataDir(projectId);
  const dataDir = path.join(root, "data");
  const runDir = path.join(root, "runs", runKey.replace(/[^A-Za-z0-9_-]/g, "_"));
  const outDir = path.join(runDir, "out");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "pixe-data.cjs"), DATA_HELPERS);
  fs.writeFileSync(path.join(runDir, "nonet.cjs"), NO_NETWORK_PRELOAD);
  return { runDir, outDir, dataDir };
}

/** Empties the output folder, so a re-run's charts are its own. */
export function clearOutputs(outDir: string): void {
  for (const f of fs.readdirSync(outDir)) fs.rmSync(path.join(outDir, f), { force: true, recursive: true });
}

export function runInSandbox(
  dirs: { runDir: string; outDir: string; dataDir: string },
  code: string,
  scriptName = "scratch.cjs",
  timeoutMs = TIMEOUT_MS,
): Promise<SandboxRun> {
  const script = path.join(dirs.runDir, path.basename(scriptName));
  // The helpers are required by a relative path that works from the script.
  fs.writeFileSync(script, code);
  const projectRoot = path.dirname(path.dirname(dirs.runDir));
  const args = [
    "--permission",
    `--allow-fs-read=${projectRoot}`,
    `--allow-fs-write=${dirs.outDir}`,
    "--require",
    path.join(dirs.runDir, "nonet.cjs"),
    script,
  ];
  const env: Record<string, string> = {
    PIXE_DATA_DIR: dirs.dataDir,
    PIXE_OUT_DIR: dirs.outDir,
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "C:\\Windows" } : {}),
  };
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: dirs.runDir, env: env as unknown as NodeJS.ProcessEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    const finish = (exitCode: number | null) => {
      clearTimeout(timer);
      const charts = [...stdout.matchAll(/^PIXE_CHART (\S+)$/gm)].map((m) => m[1]);
      const lastResult = [...stdout.matchAll(/^PIXE_RESULT (.+)$/gm)].at(-1)?.[1];
      let result: Record<string, unknown> | null = null;
      try {
        result = lastResult ? (JSON.parse(lastResult) as Record<string, unknown>) : null;
      } catch {
        result = null;
      }
      resolve({ exitCode, stdout, stderr, timedOut, charts: [...new Set(charts)], result, ms: Date.now() - started });
    };
    child.on("error", (e) => {
      stderr += String(e);
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/** What the model sees of a run: the output it printed, without the bookkeeping lines. */
export function describeRun(r: SandboxRun, limit = 6_000): string {
  const printed = r.stdout
    .split("\n")
    .filter((l) => !l.startsWith("PIXE_RESULT ") && !l.startsWith("PIXE_CHART "))
    .join("\n")
    .trim();
  const parts = [
    r.timedOut ? `The code ran out of time (${Math.round(TIMEOUT_MS / 1000)}s) and was stopped.` : `Exit code ${r.exitCode}.`,
    printed ? `Printed:\n${printed.length > limit ? printed.slice(0, limit) + `\n… (${printed.length - limit} more characters)` : printed}` : "Printed nothing.",
  ];
  if (r.stderr.trim()) parts.push(`Errors:\n${r.stderr.trim().slice(0, 3_000)}`);
  if (r.charts.length) parts.push(`Charts drawn: ${r.charts.join(", ")}`);
  if (r.result) parts.push(`result(): ${JSON.stringify(r.result).slice(0, 2_000)}`);
  return parts.join("\n\n");
}
