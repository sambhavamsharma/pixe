import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { Sandbox } from "@e2b/code-interpreter";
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
  __pixeSandboxServer?: { started: boolean; ready: boolean };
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
}

// Reset the generated app code back to the template's clean slate. Generated
// pages/components live under app/ (per the coder prompt), while shadcn UI and
// lib/ stay in place.
async function resetAppDir(): Promise<void> {
  const templateApp = path.join(LOCAL_TEMPLATE, "app");
  const workspaceApp = path.join(LOCAL_WORKSPACE, "app");
  await fs.mkdir(workspaceApp, { recursive: true });

  // Clear the directory's CONTENTS rather than the directory itself. Removing
  // and recreating the folder invalidates the running dev server's file
  // watcher, after which it serves 404 until restarted.
  for (const entry of await fs.readdir(workspaceApp)) {
    await fs.rm(path.join(workspaceApp, entry), {
      recursive: true,
      force: true,
    });
  }

  await fs.cp(templateApp, workspaceApp, { recursive: true });
}

/**
 * Waits for the dev server to answer - any answer.
 *
 * This used to require a 200, which is the wrong test for this particular
 * server: it hosts whatever the agent has written so far, so a compile error
 * renders as a 500 while the server itself is perfectly healthy. Sitting in
 * that state, every build spent the full two minutes polling for a 200 that was
 * never coming, against a server that was replying in 36ms.
 *
 * A response of any status means it is listening. Only a refused connection
 * means it is not up yet.
 */
async function waitForServer(timeoutMs = 120_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://localhost:${LOCAL_PORT}`);
      return true;
    } catch {
      // connection refused - genuinely not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function ensureServer(): Promise<void> {
  // Already serving? Any response means yes - see waitForServer.
  try {
    await fetch(`http://localhost:${LOCAL_PORT}`);
    g.__pixeSandboxServer!.ready = true;
    return;
  } catch {
    // fall through to start
  }

  if (!g.__pixeSandboxServer!.started) {
    g.__pixeSandboxServer!.started = true;
    const child = spawn(
      BASH,
      ["-c", `cd "${LOCAL_WORKSPACE_POSIX}" && npx next dev -p ${LOCAL_PORT}`],
      { cwd: LOCAL_WORKSPACE, env: process.env, detached: true, stdio: "ignore" }
    );
    child.unref();
  }

  await waitForServer();
}

class LocalSandbox implements PixeSandbox {
  sandboxId = "local";

  files = {
    write: async (filePath: string, content: string) => {
      const abs = resolveLocalPath(filePath);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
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
    await ensureServer();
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
