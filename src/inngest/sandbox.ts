import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { Sandbox } from "@e2b/code-interpreter";
import { childEnv, failedToStart, SPAWN_RETRY_DELAYS_MS } from "@/lib/child-env";
import { ensureLayoutStyles } from "@/lib/file-content";
import { killProcessTree, listenersOnPort } from "@/lib/process-tree";
import { INSPECTOR_FILENAME, INSPECTOR_SOURCE } from "@/lib/preview-inspector";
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
// Local by default: it needs nothing but Node and Git Bash. E2B is opt-in.
export const SANDBOX_PROVIDER = process.env.SANDBOX_PROVIDER ?? "local";
export const IS_LOCAL_SANDBOX = SANDBOX_PROVIDER === "local";

const E2B_TEMPLATE = "pixe-nextjs-test-912";

/**
 * The interface preview servers listen on. This computer only, by default:
 * `next dev` on its own binds every interface, which put every generated app -
 * its pages, its backend and its data - in reach of anyone on the same Wi-Fi,
 * shared or not. PIXE_PREVIEW_HOST=0.0.0.0 opts back in to that, for opening a
 * preview on a phone (the Share menu then lists the network address).
 */
export const PREVIEW_HOST = process.env.PIXE_PREVIEW_HOST?.trim() || "127.0.0.1";
export const PREVIEW_ON_NETWORK = !/^(127\.0\.0\.1|localhost|::1)$/i.test(PREVIEW_HOST);

// The base directory the agent's prompts assume ("/home/user"). For E2B this is
// the real container path; for local it is remapped onto the workspace dir.
export const SANDBOX_WORKDIR = "/home/user";

export interface PixeSandbox {
  sandboxId: string;
  /**
   * The port this sandbox's dev server listens on, from inside it.
   *
   * Was the module-level SANDBOX_INTERNAL_PORT, which stopped being a single
   * value once each project got its own workspace and its own port.
   */
  internalPort: number;
  setTimeout(ms: number): Promise<void> | void;
  getHost(port: number): string;
  files: {
    write(filePath: string, content: string): Promise<unknown>;
    /** For images and anything else a string write would corrupt. */
    writeBinary(filePath: string, content: Uint8Array): Promise<unknown>;
    readBinary?(filePath: string, limit: number): Promise<Uint8Array>;
    checkPath?(filePath: string): Promise<void>;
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

const PORT_BASE = Number(process.env.SANDBOX_PORT ?? 3100);
// 100 concurrent previews is far past what a laptop will run; the ceiling just
// stops a corrupt registry from wandering into other services' ports.
const PORT_LIMIT = PORT_BASE + 100;
const LOCAL_ROOT = path.join(process.cwd(), ".local-sandbox");
const LOCAL_TEMPLATE = path.join(LOCAL_ROOT, "template");
const LOCAL_PROJECTS = path.join(LOCAL_ROOT, "projects");
const PORT_REGISTRY = path.join(LOCAL_ROOT, "ports.json");
// Git Bash on Windows; the system bash everywhere else. PIXE_BASH overrides.
const BASH =
  process.env.PIXE_BASH ?? (process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash");

/**
 * One project's own copy of the starter project, its own port, its own log.
 *
 * Previously there was a single workspace at .local-sandbox/app on a single
 * port, so every build reset whatever the last project had built and only one
 * site could be previewed at a time - opening a second project took the first
 * one's preview away. Everything below that used to read a module constant
 * now takes one of these instead.
 */
export interface LocalWorkspace {
  projectId: string;
  dir: string;
  dirPosix: string;
  port: number;
  log: string;
}

/**
 * A project id is a cuid, but this is the only thing standing between a
 * caller-supplied string and a path, so it is not assumed.
 */
function workspaceSlug(projectId: string): string {
  const slug = projectId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  if (!slug) throw new Error(`Unusable project id for a workspace: ${projectId}`);
  return slug;
}

function readPortRegistry(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(fsSync.readFileSync(PORT_REGISTRY, "utf8"));
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [id, port] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof port === "number" && Number.isInteger(port)) out[id] = port;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The port for a project, assigned once and then remembered.
 *
 * It has to be stable across restarts: the preview URL is stored on the
 * project row, so a port that moved would leave every saved URL pointing at
 * either nothing or - worse - another project's site.
 *
 * Keyed by the slug, not the raw id, so the port and the directory always
 * agree. Keyed by the raw id, two ids that sanitise to the same directory
 * would share one workspace while each ran its own dev server on its own
 * port - two servers writing the same .next directory.
 */
function portFor(slug: string): number {
  const registry = readPortRegistry();
  const existing = registry[slug];
  if (existing && existing >= PORT_BASE && existing < PORT_LIMIT) return existing;

  const taken = new Set(Object.values(registry));
  let port = PORT_BASE;
  while (port < PORT_LIMIT && (taken.has(port) || listenersOnPort(port).length > 0)) {
    port += 1;
  }
  if (port >= PORT_LIMIT) {
    throw new Error(
      `No free preview port between ${PORT_BASE} and ${PORT_LIMIT}. ` +
        `Stop some previews, or delete ${PORT_REGISTRY}.`
    );
  }

  registry[slug] = port;
  try {
    fsSync.mkdirSync(LOCAL_ROOT, { recursive: true });
    fsSync.writeFileSync(PORT_REGISTRY, JSON.stringify(registry, null, 2), "utf8");
  } catch (e) {
    // An unwritable registry means the port is not remembered across restarts,
    // which is recoverable; refusing to build over it is not.
    console.warn("[sandbox] could not persist the port registry:", (e as Error)?.message);
  }
  return port;
}

export function workspaceFor(projectId: string): LocalWorkspace {
  const slug = workspaceSlug(projectId);
  const dir = path.join(LOCAL_PROJECTS, slug);
  return {
    projectId,
    dir,
    dirPosix: dir.split(path.sep).join("/"),
    port: portFor(slug),
    log: path.join(dir, "dev-server.log"),
  };
}

// Survive Next.js dev HMR by stashing the server handles on globalThis, one
// per project rather than one for the whole process.
const g = globalThis as unknown as {
  __pixeSandboxServers?: Record<
    string,
    { started: boolean; ready: boolean; pid?: number; lastUsed: number }
  >;
  /** A dev server being started or health-checked, per project - see ensureServer. */
  __pixeServerStarts?: Record<string, Promise<void>>;
};
g.__pixeSandboxServers ??= {};
g.__pixeServerStarts ??= {};

function serverState(projectId: string) {
  const all = g.__pixeSandboxServers!;
  all[projectId] ??= { started: false, ready: false, lastUsed: Date.now() };
  return all[projectId];
}

/**
 * How many dev servers may run at once.
 *
 * Per-project workspaces fixed one project taking another's preview away, and
 * introduced the opposite problem: nothing stopped a `next dev` per project
 * accumulating until the machine was unusable. Each is a Node process holding
 * a Turbopack build. Three is enough to switch between projects without
 * waiting for a cold start, and few enough to survive a demo laptop.
 */
const MAX_LIVE_PREVIEWS = Math.max(1, Number(process.env.MAX_LIVE_PREVIEWS ?? 3));

/**
 * Stops the least recently used previews until we are back under the cap.
 *
 * Never touches the workspace that is being brought up, and never touches one
 * with a build running in it - a reaped server mid-build would fail that
 * build's route checks for reasons nothing in its logs would explain.
 */
async function reapIdlePreviews(keep: LocalWorkspace): Promise<void> {
  const all = g.__pixeSandboxServers!;
  const live = Object.entries(all)
    .filter(([id, s]) => s.started && id !== keep.projectId && !isBuilding(id))
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);

  const over = live.length + 1 - MAX_LIVE_PREVIEWS;
  for (let i = 0; i < over; i += 1) {
    const [projectId] = live[i];
    console.warn(`[sandbox] stopping idle preview for ${projectId} (cap ${MAX_LIVE_PREVIEWS})`);
    await killServer(workspaceFor(projectId));
  }
}

/**
 * Whether a build is currently running for a project.
 *
 * Injected rather than imported: run-context imports nothing from here, and
 * importing it here would make that circular.
 */
let isBuilding: (projectId: string) => boolean = () => false;

export function setBuildActivityProbe(probe: (projectId: string) => boolean): void {
  isBuilding = probe;
}

/** Stops one project's preview. Its files stay on disk. */
export async function stopPreviewServer(projectId: string): Promise<void> {
  if (!IS_LOCAL_SANDBOX) return;
  await killServer(workspaceFor(projectId));
}

/**
 * Resolve a path the agent hands to files.write/read onto the real workspace,
 * refusing anything that would land outside it.
 *
 * `path.join` happily collapses "..", so "/home/user/../../../etc/passwd" or a
 * bare "../../../../etc/passwd" (a model can pass either shape) resolved
 * straight onto the host filesystem before this check existed - the same
 * class of escape resolveInRepo already guards against for repo mode.
 */
function resolveLocalPath(ws: LocalWorkspace, p: string): string {
  let rel = p;
  if (rel.startsWith(SANDBOX_WORKDIR)) {
    rel = rel.slice(SANDBOX_WORKDIR.length);
  }
  rel = rel.replace(/^[/\\]+/, "");
  const abs = path.join(ws.dir, rel);
  const fromWorkspace = path.relative(ws.dir, abs);
  if (fromWorkspace.startsWith("..") || path.isAbsolute(fromWorkspace)) {
    throw new Error(`Path escapes the sandbox workspace: ${p}`);
  }
  return abs;
}

/**
 * Runs a command in the workspace, retrying only when the process could not
 * be started at all - see failedToStart in src/lib/child-env.ts. A command
 * that started and failed is never retried.
 */
async function runInWorkspace(
  ws: LocalWorkspace,
  command: string,
  opts?: { onStdout?: (d: string) => void; onStderr?: (d: string) => void }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await runInWorkspaceOnce(ws, command, opts);
    } catch (e) {
      const err = e as { exitCode?: number; stdout?: string; stderr?: string };
      const retryIn = SPAWN_RETRY_DELAYS_MS[attempt];
      if (retryIn === undefined || !failedToStart(err.exitCode, err.stdout ?? "", err.stderr ?? "")) throw e;
      console.warn(`[sandbox] a process failed to start (0xC0000142); retrying in ${retryIn}ms`);
      await sleep(retryIn);
    }
  }
}

function runInWorkspaceOnce(
  ws: LocalWorkspace,
  command: string,
  opts?: { onStdout?: (d: string) => void; onStderr?: (d: string) => void }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  // Remap the container path the agent assumes onto the real workspace.
  const remapped = command.split(SANDBOX_WORKDIR).join(ws.dirPosix);
  return new Promise((resolve, reject) => {
    const child = spawn(BASH, ["-c", remapped], {
      cwd: ws.dir,
      // Never Pixe's own environment: see src/lib/child-env.ts. A generated
      // app's prisma would otherwise run against Pixe's DATABASE_URL.
      env: childEnv(),
      // No console window per command - on Windows each one costs desktop heap,
      // and running out of it is what makes process creation fail (0xC0000142).
      windowsHide: true,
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
/**
 * Packages a generated site is told it may use, so they have to be there.
 *
 * The prompt asks for Framer Motion, and every shadcn component imports `cn`
 * from "@/lib/utils", which needs tailwind-merge. Telling an agent to animate
 * with a library the sandbox cannot resolve produces a site that fails to
 * compile, and the agent has no way to tell that the instruction was the
 * problem rather than its code.
 */
const REQUIRED_PACKAGES = [
  "framer-motion",
  "tailwind-merge",
  "clsx",
  "lucide-react",
];

async function healStylesheetPackages(ws: LocalWorkspace): Promise<void> {
  const packages = new Set<string>(REQUIRED_PACKAGES);

  const css = path.join(ws.dir, "app", "globals.css");
  try {
    const source = await fs.readFile(css, "utf8");
    // Bare specifiers only: "./x.css" is a file in the project, not a package.
    for (const [, name] of source.matchAll(/@import\s+["']([^"'.][^"']*)["']/g)) {
      const pkg = name.split("/")[0];
      if (pkg && pkg !== "tailwindcss") packages.add(pkg);
    }
  } catch {
    // No stylesheet yet; the required list still applies.
  }

  for (const name of packages) {
    const installed = path.join(ws.dir, "node_modules", name);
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

async function ensureWorkspace(ws: LocalWorkspace): Promise<void> {
  if (!(await pathExists(LOCAL_TEMPLATE))) {
    throw new Error(
      `Local sandbox template missing at ${LOCAL_TEMPLATE}. ` +
        `Scaffold it once with create-next-app + shadcn (see .local-sandbox/scaffold.log).`
    );
  }

  if (!(await pathExists(ws.dir))) {
    await fs.mkdir(ws.dir, { recursive: true });
    // Share node_modules with the template via a junction (no admin needed on
    // Windows) so we don't copy hundreds of MB per workspace.
    const templateNodeModules = path.join(LOCAL_TEMPLATE, "node_modules");
    const workspaceNodeModules = path.join(ws.dir, "node_modules");
    if (
      (await pathExists(templateNodeModules)) &&
      !(await pathExists(workspaceNodeModules))
    ) {
      await fs.symlink(templateNodeModules, workspaceNodeModules, "junction");
    }
    // Copy everything else from the template.
    await fs.cp(LOCAL_TEMPLATE, ws.dir, {
      recursive: true,
      filter: (src) =>
        !src.includes(`${path.sep}node_modules`) &&
        !src.includes(`${path.sep}.next`) &&
        !src.includes(`${path.sep}.git`),
    });
  }

  // Checked on every run, not only on creation: the workspace persists, and a
  // node_modules that was complete once can stop being so.
  await healStylesheetPackages(ws);
  await healSharedLib(ws);
  await installInspector(ws);
}

/**
 * The preview editor's script (src/lib/preview-inspector.ts), at the workspace
 * root where Next.js picks it up. Rewritten only when it differs, since every
 * write makes the dev server rebuild the client.
 */
async function installInspector(ws: LocalWorkspace): Promise<void> {
  const target = path.join(ws.dir, INSPECTOR_FILENAME);
  try {
    const current = await fs.readFile(target, "utf8").catch(() => null);
    if (current !== INSPECTOR_SOURCE) await fs.writeFile(target, INSPECTOR_SOURCE, "utf8");
  } catch (e) {
    // Without it the preview cannot be edited by pointing, and nothing else changes.
    console.warn("[sandbox] could not install the preview editor:", (e as Error)?.message);
  }
}

/**
 * The cn() helper every shadcn component imports.
 *
 * It lives in lib/, which resetAppDir does not touch, so a workspace that has
 * it keeps it - and a workspace created from a template that lacked it never
 * had one. Copied from the template when missing so a fresh checkout is not
 * broken on the first component that uses a button.
 */
async function healSharedLib(ws: LocalWorkspace): Promise<void> {
  const target = path.join(ws.dir, "lib", "utils.ts");
  if (await pathExists(target)) return;

  const source = path.join(LOCAL_TEMPLATE, "lib", "utils.ts");
  if (!(await pathExists(source))) return;

  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(source, target);
  console.warn("[sandbox] restored lib/utils.ts into the workspace");
}

// Reset the generated app code back to the template's clean slate. Generated
// pages/components live under app/ (per the coder prompt), while shadcn UI and
// lib/ stay in place.
async function resetAppDir(ws: LocalWorkspace): Promise<void> {
  const templateApp = path.join(LOCAL_TEMPLATE, "app");
  const workspaceApp = path.join(ws.dir, "app");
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
// Per workspace now (ws.log), so one project's Turbopack panic is not
// interleaved with another's output in a single shared file.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The status the dev server answers with, or null when nothing is listening.
 *
 * "Listening" and "healthy" are two different questions and this only answers
 * the first. A compile error in generated code renders as a 500 from a server
 * that is working perfectly, so waiting for a 200 is the wrong test while a
 * build is in progress - it used to cost two minutes of polling per run.
 */
async function probeServer(ws: LocalWorkspace): Promise<number | null> {
  try {
    // 127.0.0.1, not localhost: it answers whichever interface the server is
    // bound to, and never waits on an IPv6 attempt first.
    const res = await fetch(`http://127.0.0.1:${ws.port}`, {
      cache: "no-store",
    });
    return res.status;
  } catch {
    return null;
  }
}

/** Waits until something is listening; returns the status it answered with. */
async function waitForServer(
  ws: LocalWorkspace,
  timeoutMs = 120_000
): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = await probeServer(ws);
    if (status !== null) return status;
    if (Date.now() >= deadline) return null;
    await sleep(500);
  }
}

/** Stops the dev server, including the shell and npx wrappers around it. */
async function killServer(ws: LocalWorkspace): Promise<void> {
  const state = serverState(ws.projectId);
  const targets = new Set<number>(listenersOnPort(ws.port));
  const known = state.pid;
  if (known) targets.add(known);

  // The server sits under bash -> npx -> node, so the whole tree goes.
  for (const pid of targets) killProcessTree(pid);

  state.started = false;
  state.ready = false;
  state.pid = undefined;

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (await probeServer(ws)) !== null) {
    await sleep(250);
  }
}

function startServer(ws: LocalWorkspace): void {
  // Appended to, not truncated, so a crash right after start is still readable.
  let stdio: "ignore" | ["ignore", number, number] = "ignore";
  try {
    fsSync.mkdirSync(ws.dir, { recursive: true });
    const fd = fsSync.openSync(ws.log, "a");
    stdio = ["ignore", fd, fd];
  } catch {
    // Without a log we still want a server.
  }

  const child = spawn(
    BASH,
    ["-c", `cd "${ws.dirPosix}" && npx next dev -H ${PREVIEW_HOST} -p ${ws.port}`],
    // The preview runs with its own .env, not Pixe's database or credentials.
    { cwd: ws.dir, env: childEnv(), detached: true, stdio, windowsHide: true }
  );
  const state = serverState(ws.projectId);
  state.started = true;
  state.pid = child.pid;
  child.unref();
}

/** The last few lines the dev server printed, for a failure report. */
export async function readServerLog(
  projectId: string,
  maxChars = 2000
): Promise<string> {
  if (!IS_LOCAL_SANDBOX) return "";
  try {
    const text = await fs.readFile(workspaceFor(projectId).log, "utf8");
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
async function ensureServer(ws: LocalWorkspace, pristine = false): Promise<void> {
  // One start at a time per project: two would race for the same port.
  const pending = g.__pixeServerStarts![ws.projectId];
  if (pending) return pending;
  const start = ensureServerOnce(ws, pristine).finally(() => {
    delete g.__pixeServerStarts![ws.projectId];
  });
  g.__pixeServerStarts![ws.projectId] = start;
  return start;
}

/** Whether app/page.tsx is still the template's, so a non-200 can only be the server's fault. */
async function pageIsTemplate(ws: LocalWorkspace): Promise<boolean> {
  try {
    const [mine, template] = await Promise.all([
      fs.readFile(path.join(ws.dir, "app", "page.tsx"), "utf8"),
      fs.readFile(path.join(LOCAL_TEMPLATE, "app", "page.tsx"), "utf8"),
    ]);
    return mine === template;
  } catch {
    return false;
  }
}

async function ensureServerOnce(ws: LocalWorkspace, pristine: boolean): Promise<void> {
  serverState(ws.projectId).lastUsed = Date.now();
  let status = await probeServer(ws);

  if (status === null) {
    // Only when actually starting one: an already-running server costs
    // nothing to keep, and reaping on every touch would thrash.
    await reapIdlePreviews(ws);
    startServer(ws);
    status = await waitForServer(ws);
  }

  /*
   * The server now comes up while the build is already writing files, so by
   * the time it answers, the page may be the agent's and a 500 may be the
   * agent's compile error. Only an untouched template page proves the server
   * itself is wedged.
   */
  if (pristine && status !== 200 && (await pageIsTemplate(ws))) {
    console.warn(
      `[sandbox] dev server answered ${status ?? "nothing"} for the untouched ` +
        `template page - restarting it`
    );
    await killServer(ws);
    startServer(ws);
    status = await waitForServer(ws);
    if (status !== 200) {
      console.warn(
        `[sandbox] dev server still answering ${status ?? "nothing"} after a ` +
          `restart; see ${ws.log}`
      );
    }
  }

  serverState(ws.projectId).ready = status !== null;
}

class LocalSandbox implements PixeSandbox {
  readonly sandboxId: string;
  readonly internalPort: number;
  private readonly ws: LocalWorkspace;

  constructor(ws: LocalWorkspace) {
    this.ws = ws;
    // Was the constant "local" for every sandbox. The id is what a resumed run
    // reconnects with, so it has to say WHICH workspace.
    this.sandboxId = `local:${ws.projectId}`;
    this.internalPort = ws.port;
  }

  files = {
    checkPath: async (filePath: string) => {
      const root = await fs.realpath(this.ws.dir);
      let candidate = resolveLocalPath(this.ws, filePath);
      while (true) {
        const stat = await fs.lstat(candidate).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        });
        if (stat) {
          const relative = path.relative(root, await fs.realpath(candidate));
          if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new Error(`Path escapes the sandbox workspace: ${filePath}`);
          }
          return;
        }
        candidate = path.dirname(candidate);
      }
    },
    write: async (filePath: string, content: string) => {
      const abs = resolveLocalPath(this.ws, filePath);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
    },
    writeBinary: async (filePath: string, content: Uint8Array) => {
      const abs = resolveLocalPath(this.ws, filePath);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
    },
    readBinary: async (filePath: string, limit: number) => {
      const abs = resolveLocalPath(this.ws, filePath);
      await this.files.checkPath(filePath);
      const handle = await fs.open(abs, "r");
      try {
        const { size } = await handle.stat();
        if (size > limit) throw new Error(`Asset is too large to snapshot: ${filePath}`);
        return await handle.readFile();
      } finally { await handle.close(); }
    },
    read: async (filePath: string) => {
      const abs = resolveLocalPath(this.ws, filePath);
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
    ) => runInWorkspace(this.ws, command, opts),
  };

  setTimeout() {
    // No-op locally; the workspace server is long-lived.
  }

  getHost() {
    return `localhost:${this.ws.port}`;
  }
}

// --- Public API -------------------------------------------------------------

export async function createSandbox(projectId: string): Promise<PixeSandbox> {
  if (IS_LOCAL_SANDBOX) {
    const ws = workspaceFor(projectId);
    await ensureWorkspace(ws);
    await resetAppDir(ws);
    /*
     * Started, not awaited. A cold workspace took 43-132 s to compile its first
     * page, and nothing before the first check needs the server: the design
     * direction, the photos, the generated backend and the planner all work
     * on files. Whatever needs it waits with whenServerReady. The workspace is
     * the pristine template right now, so the server can be health-checked
     * against a page that is known to compile.
     */
    void ensureServer(ws, true).catch((e) =>
      console.warn(`[sandbox] dev server for ${projectId} failed to start:`, (e as Error)?.message),
    );
    await setSandboxOwner(projectId);
    return new LocalSandbox(ws);
  }

  const sandbox = await Sandbox.create(E2B_TEMPLATE);
  await sandbox.setTimeout(SANDBOX_TIMEOUT);
  return withInternalPort(sandbox as unknown as PixeSandbox, 3000);
}

/**
 * E2B's own Sandbox has no internalPort, and its app is always on 3000.
 * Attaching it keeps every caller reading one field rather than branching on
 * which provider it happens to be talking to.
 */
function withInternalPort(sandbox: PixeSandbox, port: number): PixeSandbox {
  if (typeof sandbox.internalPort === "number") return sandbox;
  return Object.assign(sandbox, { internalPort: port });
}

export async function connectSandbox(
  sandboxId: string,
  projectId?: string
): Promise<PixeSandbox> {
  if (IS_LOCAL_SANDBOX) {
    /*
     * Prefer the explicit project id, and fall back to the one encoded in the
     * sandbox id. Ids stored before workspaces were per-project are the bare
     * string "local" and carry no project, which is unresolvable now - better
     * to say so than to silently attach to the wrong site.
     */
    const id = projectId ?? (sandboxId.startsWith("local:") ? sandboxId.slice(6) : "");
    if (!id) {
      throw new Error(
        `Cannot reconnect to "${sandboxId}": it predates per-project ` +
          `workspaces. Re-run the build to create one.`
      );
    }
    const ws = workspaceFor(id);
    await ensureWorkspace(ws);
    // A server already on its way up is left to it: waiting here would make
    // every file write during the build wait for a compile it does not need.
    if (!g.__pixeServerStarts![id]) await ensureServer(ws);
    return new LocalSandbox(ws);
  }

  const sandbox = await Sandbox.connect(sandboxId);
  await sandbox.setTimeout(SANDBOX_TIMEOUT);
  return withInternalPort(sandbox as unknown as PixeSandbox, 3000);
}

/**
 * Resolves once the project's dev server is up, for anything that is about to
 * talk to it: a check, a screenshot, an agent's curl. Immediate when no start
 * is in progress, and for E2B, whose sandbox is serving when it is created.
 */
export function whenServerReady(projectId: string): Promise<void> {
  if (!IS_LOCAL_SANDBOX) return Promise.resolve();
  return (g.__pixeServerStarts![projectId] ?? Promise.resolve()).catch(() => {});
}

export function getSandboxUrl(sandbox: PixeSandbox): string {
  if (IS_LOCAL_SANDBOX) {
    // From the sandbox, not a module constant - each project has its own port.
    return `http://${sandbox.getHost(sandbox.internalPort)}`;
  }
  return `https://${sandbox.getHost(3000)}`;
}

/**
 * Whether this project has a workspace of its own on disk, with a build in it.
 *
 * This replaces sandboxOwner(), which answered "which single project is
 * currently in the one shared workspace" - a question that no longer has a
 * meaning now that every project has its own. Callers only ever wanted to
 * know whether THIS project's files are live, and that is now a local fact
 * about one directory rather than a global one.
 *
 * Kept outside app/, which resetAppDir clears.
 */
export async function hasWorkspace(projectId: string): Promise<boolean> {
  if (!IS_LOCAL_SANDBOX) return false;
  return pathExists(path.join(workspaceFor(projectId).dir, "app"));
}

/** Marks a workspace as built, so a later visit knows not to re-seed it. */
function builtMarker(ws: LocalWorkspace): string {
  return path.join(ws.dir, ".pixe-built");
}

/** Whether a build has ever finished in this project's workspace. */
export async function workspaceIsSeeded(projectId: string): Promise<boolean> {
  if (!IS_LOCAL_SANDBOX) return false;
  return pathExists(builtMarker(workspaceFor(projectId)));
}

/**
 * Where the local sandbox keeps the pristine starter project and the workspace
 * the preview is served from, or null when builds run in the cloud.
 */
export function localSandboxDirs(
  projectId: string
): { template: string; workspace: string } | null {
  if (!IS_LOCAL_SANDBOX) return null;
  return { template: LOCAL_TEMPLATE, workspace: workspaceFor(projectId).dir };
}

/**
 * Makes sure the local preview is being served, and returns its URL.
 *
 * The dev server is a detached process. It can crash (a Turbopack panic), be
 * killed, or not survive a restart of the machine, and nothing brought it back
 * until the next build - so the project already in the workspace sat behind a
 * dead preview. Cloud sandboxes manage their own lifecycle; local only.
 */
export async function ensurePreviewServer(projectId: string): Promise<string | null> {
  if (!IS_LOCAL_SANDBOX) return null;
  const ws = workspaceFor(projectId);
  if (!(await pathExists(ws.dir))) return null;
  // A workspace from before the preview editor existed gets it on reopening.
  await installInspector(ws);
  await ensureServer(ws, false);
  return `http://localhost:${ws.port}`;
}

export async function setSandboxOwner(projectId: string): Promise<void> {
  if (!IS_LOCAL_SANDBOX) return;
  const ws = workspaceFor(projectId);
  try {
    await fs.mkdir(ws.dir, { recursive: true });
    await fs.writeFile(builtMarker(ws), new Date().toISOString(), "utf8");
  } catch (e) {
    console.warn("[sandbox] could not mark the workspace built:", (e as Error)?.message);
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
  assets: Record<string, Uint8Array> = {},
): Promise<string | null> {
  if (!IS_LOCAL_SANDBOX) return null;

  const ws = workspaceFor(projectId);
  await ensureWorkspace(ws);
  await resetAppDir(ws);

  const sandbox = new LocalSandbox(ws);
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
  for (const [file, contents] of Object.entries(assets)) {
    await sandbox.files.checkPath(file);
    await sandbox.files.writeBinary(file, contents);
  }

  await setSandboxOwner(projectId);
  await ensureServer(ws, false);
  return getSandboxUrl(sandbox);
}
