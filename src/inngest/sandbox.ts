import { spawn, spawnSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { Sandbox } from "@e2b/code-interpreter";
import { ensureLayoutStyles } from "@/lib/file-content";
import { SANDBOX_TIMEOUT } from "./types";

/**
 * Sandbox provider abstraction.
 *
 * SANDBOX_PROVIDER selects where generated code runs:
 *   "e2b"   (default) — the cloud E2B container (needs E2B_API_KEY).
 *   "local"           — a Next.js workspace on this machine, served on
 *                       SANDBOX_PORT. No cloud account needed; commands run
 *                       through Git Bash so the Linux-style commands the agent
 *                       emits (and the verify step) still work on Windows.
 *
 * Both providers expose the same minimal surface the agent/tools rely on.
 */
export const SANDBOX_PROVIDER = process.env.SANDBOX_PROVIDER ?? "e2b";
export const IS_LOCAL_SANDBOX = SANDBOX_PROVIDER === "local";

const E2B_TEMPLATE = "pixe-nextjs-test-912";

// The base directory the agent's prompts assume ("/home/user"). For E2B this is
// the real container path; for local it is remapped onto the workspace dir.
export const SANDBOX_WORKDIR = "/home/user";

export interface PixeSandbox {
  sandboxId: string;
  setTimeout(ms: number): Promise<void> | void;
  getHost(port: number): string;
  files: {
    write(filePath: string, content: string): Promise<unknown>;
    /** For images and anything else a string write would corrupt. */
    writeBinary(filePath: string, content: Uint8Array): Promise<unknown>;
    read(filePath: string): Promise<string>;
  };
  commands: {
    run(
      command: string,
      opts?: {
        onStdout?: (data: string) => void;
        onStderr?: (data: string) => void;
      }
    ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  };
}

// --- Local sandbox implementation -------------------------------------------

const LOCAL_PORT = Number(process.env.SANDBOX_PORT ?? 3100);
const LOCAL_ROOT = path.join(process.cwd(), ".local-sandbox");
const LOCAL_TEMPLATE = path.join(LOCAL_ROOT, "template");
const LOCAL_WORKSPACE = path.join(LOCAL_ROOT, "app");
const LOCAL_WORKSPACE_POSIX = LOCAL_WORKSPACE.replace(/\\/g, "/");
const BASH =
  process.env.PIXE_BASH ?? "C:/Program Files/Git/bin/bash.exe";

// The port the verify step should curl. Inside E2B the app is on 3000; locally
// it is on LOCAL_PORT.
export const SANDBOX_INTERNAL_PORT = IS_LOCAL_SANDBOX ? LOCAL_PORT : 3000;

// Survive Next.js dev HMR by stashing the server handle on globalThis.
const g = globalThis as unknown as {
  __pixeSandboxServer?: { started: boolean; ready: boolean; pid?: number };
};
g.__pixeSandboxServer ??= { started: false, ready: false };

function resolveLocalPath(p: string): string {
  let rel = p;
  if (rel.startsWith(SANDBOX_WORKDIR)) {
    rel = rel.slice(SANDBOX_WORKDIR.length);
  }
  rel = rel.replace(/^[/\\]+/, "");
  return path.join(LOCAL_WORKSPACE, rel);
}

function runInWorkspace(
  command: string,
  opts?: { onStdout?: (d: string) => void; onStderr?: (d: string) => void }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  // Remap the container path the agent assumes onto the real workspace.
  const remapped = command.split(SANDBOX_WORKDIR).join(LOCAL_WORKSPACE_POSIX);
  return new Promise((resolve, reject) => {
    const child = spawn(BASH, ["-c", remapped], {
      cwd: LOCAL_WORKSPACE,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      const s = d.toString();
      stdout += s;
      opts?.onStdout?.(s);
    });
    child.stderr.on("data", (d) => {
      const s = d.toString();
      stderr += s;
      opts?.onStderr?.(s);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const exitCode = code ?? 1;
      if (exitCode === 0) {
        resolve({ stdout, stderr, exitCode });
      } else {
        // Match E2B semantics: a non-zero exit rejects.
        reject(
          Object.assign(
            new Error(`Command exited with ${exitCode}: ${stderr || stdout}`),
            { stdout, stderr, exitCode }
          )
        );
      }
    });
  });
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes sure every package the stylesheet imports is actually installed.
 *
 * app/globals.css does `@import "tw-animate-css"`, and the workspace's
 * node_modules had been materialised as a real directory rather than the
 * junction to the template's, missing that package. Turbopack does not report
 * it as a missing module - it panics, the dev server dies, and every route
 * returns 500:
 *
 *   Vc<FileSystemPath>("").join("../../node_modules/tw-animate-css/...")
 *   leaves the filesystem root
 *
 * Which made this the worst kind of failure: a generated site that correctly
 * imported its stylesheet crashed, while one that forgot to import it served
 * happily and rendered as unstyled HTML. The broken thing worked and the
 * correct thing did not.
 */
async function healStylesheetPackages(): Promise<void> {
  const css = path.join(LOCAL_WORKSPACE, "app", "globals.css");
  let source: string;
  try {
    source = await fs.readFile(css, "utf8");
  } catch {
    return;
  }

  // Bare specifiers only: "./x.css" is a file in the project, not a package.
  const packages = [...source.matchAll(/@import\s+["']([^"'.][^"']*)["']/g)]
    .map((m) => m[1].split("/")[0])
    .filter((name) => name && name !== "tailwindcss");

  for (const name of new Set(packages)) {
    const installed = path.join(LOCAL_WORKSPACE, "node_modules", name);
    if (await pathExists(installed)) continue;

    const fromTemplate = path.join(LOCAL_TEMPLATE, "node_modules", name);
    if (!(await pathExists(fromTemplate))) {
      console.warn(
        `[sandbox] ${name} is imported by globals.css but is not installed ` +
          `in the template either - the dev server will fail to compile CSS`
      );
      continue;
    }

    console.warn(`[sandbox] restoring missing package ${name} into the workspace`);
    await fs.cp(fromTemplate, installed, { recursive: true });
  }
}

async function ensureWorkspace(): Promise<void> {
  if (!(await pathExists(LOCAL_TEMPLATE))) {
    throw new Error(
      `Local sandbox template missing at ${LOCAL_TEMPLATE}. ` +
        `Scaffold it once with create-next-app + shadcn (see .local-sandbox/scaffold.log).`
    );
  }

  if (!(await pathExists(LOCAL_WORKSPACE))) {
    await fs.mkdir(LOCAL_WORKSPACE, { recursive: true });
    // Share node_modules with the template via a junction (no admin needed on
    // Windows) so we don't copy hundreds of MB per workspace.
    const templateNodeModules = path.join(LOCAL_TEMPLATE, "node_modules");
    const workspaceNodeModules = path.join(LOCAL_WORKSPACE, "node_modules");
    if (
      (await pathExists(templateNodeModules)) &&
      !(await pathExists(workspaceNodeModules))
    ) {
      await fs.symlink(templateNodeModules, workspaceNodeModules, "junction");
    }
    // Copy everything else from the template.
    await fs.cp(LOCAL_TEMPLATE, LOCAL_WORKSPACE, {
      recursive: true,
      filter: (src) =>
        !src.includes(`${path.sep}node_modules`) &&
        !src.includes(`${path.sep}.next`) &&
        !src.includes(`${path.sep}.git`),
    });
  }

  // Checked on every run, not only on creation: the workspace persists, and a
  // node_modules that was complete once can stop being so.
  await healStylesheetPackages();
}

// Reset the generated app code back to the template's clean slate. Generated
// pages/components live under app/ (per the coder prompt), while shadcn UI and
// lib/ stay in place.
async function resetAppDir(): Promise<void> {
  const templateApp = path.join(LOCAL_TEMPLATE, "app");
  const workspaceApp = path.join(LOCAL_WORKSPACE, "app");
  await fs.mkdir(workspaceApp, { recursive: true });

  /*
   * Overwrite the template's own files in place, and delete only what the last
   * run generated on top of them.
   *
   * Clearing the directory's contents wholesale - even keeping the directory
   * itself - meant app/layout.tsx vanished for a moment while a dev server was
   * watching it. That leaves the App Router with no root: Next falls back to
   * the pages-router error page and then answers 500 for every request, on
   * every later build, long after the file is back. This way there is never an
   * instant where the root layout or page is missing.
   */
  const fromTemplate = new Set(await fs.readdir(templateApp));

  await fs.cp(templateApp, workspaceApp, { recursive: true, force: true });

  for (const entry of await fs.readdir(workspaceApp)) {
    if (fromTemplate.has(entry)) continue;
    await fs.rm(path.join(workspaceApp, entry), {
      recursive: true,
      force: true,
    });
  }
}

// The dev server used to be spawned with stdio "ignore", so when it broke
// there was nothing to look at - only a 500 with no explanation. Its output
// goes here now, and the tail is handed to the agent when a page fails to
// render, since the compile error is exactly what it needs to fix it.
const LOCAL_LOG = path.join(LOCAL_ROOT, "dev-server.log");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The status the dev server answers with, or null when nothing is listening.
 *
 * "Listening" and "healthy" are two different questions and this only answers
 * the first. A compile error in generated code renders as a 500 from a server
 * that is working perfectly, so waiting for a 200 is the wrong test while a
 * build is in progress - it used to cost two minutes of polling per run.
 */
async function probeServer(): Promise<number | null> {
  try {
    const res = await fetch(`http://localhost:${LOCAL_PORT}`, {
      cache: "no-store",
    });
    return res.status;
  } catch {
    return null;
  }
}

/** Waits until something is listening; returns the status it answered with. */
async function waitForServer(timeoutMs = 120_000): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = await probeServer();
    if (status !== null) return status;
    if (Date.now() >= deadline) return null;
    await sleep(500);
  }
}

/** PIDs listening on a port, so a server we did not spawn can still be cleared. */
function listenersOnPort(port: number): number[] {
  const pids = new Set<number>();
  try {
    if (process.platform === "win32") {
      const out = spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout ?? "";
      for (const line of out.split("\n")) {
        if (!line.includes("LISTENING")) continue;
        if (!new RegExp(`[:.]${port}\\s`).test(line)) continue;
        const pid = Number(line.trim().split(/\s+/).pop());
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      }
    } else {
      const out =
        spawnSync("lsof", ["-ti", `tcp:${port}`], { encoding: "utf8" }).stdout ?? "";
      for (const line of out.split("\n")) {
        const pid = Number(line.trim());
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      }
    }
  } catch {
    // Nothing to enumerate with; fall back to the pid we remember.
  }
  return [...pids];
}

/** Stops the dev server, including the shell and npx wrappers around it. */
async function killServer(): Promise<void> {
  const targets = new Set<number>(listenersOnPort(LOCAL_PORT));
  const known = g.__pixeSandboxServer!.pid;
  if (known) targets.add(known);

  for (const pid of targets) {
    try {
      if (process.platform === "win32") {
        // The server sits under bash -> npx -> node, so the whole tree goes.
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"]);
      } else {
        process.kill(pid, "SIGKILL");
      }
    } catch {
      // Already gone.
    }
  }

  g.__pixeSandboxServer!.started = false;
  g.__pixeSandboxServer!.ready = false;
  g.__pixeSandboxServer!.pid = undefined;

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (await probeServer()) !== null) {
    await sleep(250);
  }
}

function startServer(): void {
  // Appended to, not truncated, so a crash right after start is still readable.
  let stdio: "ignore" | ["ignore", number, number] = "ignore";
  try {
    fsSync.mkdirSync(LOCAL_ROOT, { recursive: true });
    const fd = fsSync.openSync(LOCAL_LOG, "a");
    stdio = ["ignore", fd, fd];
  } catch {
    // Without a log we still want a server.
  }

  const child = spawn(
    BASH,
    ["-c", `cd "${LOCAL_WORKSPACE_POSIX}" && npx next dev -p ${LOCAL_PORT}`],
    { cwd: LOCAL_WORKSPACE, env: process.env, detached: true, stdio }
  );
  g.__pixeSandboxServer!.started = true;
  g.__pixeSandboxServer!.pid = child.pid;
  child.unref();
}

/** The last few lines the dev server printed, for a failure report. */
export async function readServerLog(maxChars = 2000): Promise<string> {
  try {
    const text = await fs.readFile(LOCAL_LOG, "utf8");
    return text.slice(-maxChars).trim();
  } catch {
    return "";
  }
}

/**
 * Brings up a dev server that is actually serving the app.
 *
 * `pristine` says the workspace was just reset, so app/page.tsx is the
 * template's own page - one we know compiles. That makes the check
 * unambiguous at this one moment: anything other than 200 is the server being
 * wedged, not the generated code, and it gets restarted.
 *
 * Without that, a server stuck answering 500 counted as ready forever, and
 * every build after it failed verification with "Expected HTTP 200 but got
 * 500" no matter what the agent wrote.
 */
async function ensureServer(pristine = false): Promise<void> {
  let status = await probeServer();

  if (status === null) {
    startServer();
    status = await waitForServer();
  }

  if (pristine && status !== 200) {
    console.warn(
      `[sandbox] dev server answered ${status ?? "nothing"} for the untouched ` +
        `template page - restarting it`
    );
    await killServer();
    startServer();
    status = await waitForServer();
    if (status !== 200) {
      console.warn(
        `[sandbox] dev server still answering ${status ?? "nothing"} after a ` +
          `restart; see ${LOCAL_LOG}`
      );
    }
  }

  g.__pixeSandboxServer!.ready = status !== null;
}

class LocalSandbox implements PixeSandbox {
  sandboxId = "local";

  files = {
    write: async (filePath: string, content: string) => {
      const abs = resolveLocalPath(filePath);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
    },
    writeBinary: async (filePath: string, content: Uint8Array) => {
      const abs = resolveLocalPath(filePath);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
    },
    read: async (filePath: string) => {
      const abs = resolveLocalPath(filePath);
      return fs.readFile(abs, "utf8");
    },
  };

  commands = {
    run: (
      command: string,
      opts?: {
        onStdout?: (data: string) => void;
        onStderr?: (data: string) => void;
      }
    ) => runInWorkspace(command, opts),
  };

  setTimeout() {
    // No-op locally; the workspace server is long-lived.
  }

  getHost() {
    return `localhost:${LOCAL_PORT}`;
  }
}

// --- Public API -------------------------------------------------------------

export async function createSandbox(): Promise<PixeSandbox> {
  if (IS_LOCAL_SANDBOX) {
    await ensureWorkspace();
    await resetAppDir();
    // The workspace is the pristine template right now, so the server can be
    // health-checked against a page that is known to compile.
    await ensureServer(true);
    return new LocalSandbox();
  }

  const sandbox = await Sandbox.create(E2B_TEMPLATE);
  await sandbox.setTimeout(SANDBOX_TIMEOUT);
  return sandbox as unknown as PixeSandbox;
}

export async function connectSandbox(sandboxId: string): Promise<PixeSandbox> {
  if (IS_LOCAL_SANDBOX) {
    await ensureServer();
    return new LocalSandbox();
  }

  const sandbox = await Sandbox.connect(sandboxId);
  await sandbox.setTimeout(SANDBOX_TIMEOUT);
  return sandbox as unknown as PixeSandbox;
}

export function getSandboxUrl(sandbox: PixeSandbox): string {
  if (IS_LOCAL_SANDBOX) {
    return `http://localhost:${LOCAL_PORT}`;
  }
  return `https://${sandbox.getHost(3000)}`;
}

/**
 * Which project's site the shared workspace currently holds.
 *
 * There is one local workspace and every build resets it, so opening a project
 * finished a while ago showed whatever the last build left behind - usually
 * the untouched Next.js starter page. The finished files are still in the
 * fragment, so the preview can be put back; this marker is what says whether
 * it needs to be.
 *
 * Kept outside app/, which resetAppDir clears.
 */
const OWNER_FILE = path.join(LOCAL_ROOT, "workspace-owner");

export async function sandboxOwner(): Promise<string | null> {
  if (!IS_LOCAL_SANDBOX) return null;
  try {
    return (await fs.readFile(OWNER_FILE, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

export async function setSandboxOwner(projectId: string): Promise<void> {
  if (!IS_LOCAL_SANDBOX) return;
  try {
    await fs.mkdir(LOCAL_ROOT, { recursive: true });
    await fs.writeFile(OWNER_FILE, projectId, "utf8");
  } catch (e) {
    console.warn("[sandbox] could not record the owner:", (e as Error)?.message);
  }
}

/**
 * Puts a finished project's files back into the workspace so its preview works
 * again, and returns where it is served.
 *
 * Resets first: leftovers from whatever was built last would otherwise sit
 * alongside these files, and a stale route still answers.
 */
export async function restoreProjectFiles(
  projectId: string,
  files: Record<string, string>,
): Promise<string | null> {
  if (!IS_LOCAL_SANDBOX) return null;

  await ensureWorkspace();
  await resetAppDir();

  const sandbox = new LocalSandbox();
  for (const [file, contents] of Object.entries(files)) {
    try {
      /*
       * Repaired on the way back in, not just on the way out.
       *
       * A fragment is a record of what was written at the time, and anything
       * built before the layout guard existed carries a root layout with no
       * stylesheet import - restoring it verbatim would faithfully reproduce
       * an unstyled site.
       */
      const { content } = ensureLayoutStyles(file, contents);
      await sandbox.files.write(file, content);
    } catch (e) {
      console.warn(
        `[sandbox] could not restore ${file}:`,
        (e as Error)?.message,
      );
    }
  }

  await setSandboxOwner(projectId);
  await ensureServer(false);
  return getSandboxUrl(sandbox);
}
