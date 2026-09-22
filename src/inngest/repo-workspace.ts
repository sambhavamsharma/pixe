import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Repository workspaces.
 *
 * Where the old sandbox served a generated Next.js app, this one checks out a
 * real repository and lets the agent work inside it. Two deliberate differences
 * from the previous sandbox:
 *
 *  1. The workspace is PERSISTENT per project. A follow-up message continues
 *     from the previous change instead of resetting to a clean template.
 *  2. `run` never throws on a non-zero exit. A failing test suite is normal and
 *     useful signal, so the agent gets { stdout, stderr, exitCode } and decides
 *     what to do.
 *
 * Nothing is ever pushed. Publishing a branch or opening a pull request is an
 * explicit, user-initiated action outside this module.
 */

const ROOT = path.join(process.cwd(), ".workspaces");
const BASH = process.env.PIXE_BASH ?? "C:/Program Files/Git/bin/bash.exe";

/** Max characters of command output handed back to the model. */
const MAX_OUTPUT = 12_000;

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface RepoWorkspace {
  projectId: string;
  /** Absolute path to the checkout. */
  dir: string;
  /** POSIX form of `dir`, suitable for the shell. */
  posixDir: string;
  branch: string;
  baseBranch: string;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

export function truncate(text: string, max = MAX_OUTPUT): string {
  if (text.length <= max) return text;
  return (
    text.slice(0, max) +
    `\n… [truncated ${text.length - max} more characters]`
  );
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
 * Run a shell command inside the workspace. Resolves for any exit code; only a
 * failure to spawn rejects.
 */
export function run(
  ws: RepoWorkspace,
  command: string,
  opts?: { timeoutMs?: number }
): Promise<CommandResult> {
  const timeoutMs = opts?.timeoutMs ?? 240_000;

  return new Promise((resolve, reject) => {
    const child = spawn(BASH, ["-lc", command], {
      cwd: ws.dir,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", CI: "1" },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve({
        stdout: truncate(stdout),
        stderr: truncate(stderr + `\n[command timed out after ${timeoutMs}ms]`),
        exitCode: 124,
      });
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: truncate(stdout),
        stderr: truncate(stderr),
        exitCode: code ?? 1,
      });
    });
  });
}

/** Resolve a repo-relative path to an absolute one, refusing escapes. */
export function resolveInRepo(ws: RepoWorkspace, filePath: string): string {
  const cleaned = filePath.replace(/^[/\\]+/, "");
  const abs = path.resolve(ws.dir, cleaned);
  const rel = path.relative(ws.dir, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes the repository: ${filePath}`);
  }
  return abs;
}

export async function readRepoFile(
  ws: RepoWorkspace,
  filePath: string
): Promise<string> {
  return fs.readFile(resolveInRepo(ws, filePath), "utf8");
}

export async function writeRepoFile(
  ws: RepoWorkspace,
  filePath: string,
  content: string
): Promise<void> {
  const abs = resolveInRepo(ws, filePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, "utf8");
}

/**
 * Clone the repository if this project has no workspace yet, otherwise reuse
 * the existing checkout. Returns a handle describing the working branch.
 */
export async function openRepoWorkspace(input: {
  projectId: string;
  repoUrl: string;
  baseBranch?: string;
}): Promise<RepoWorkspace> {
  const baseBranch = input.baseBranch?.trim() || "main";
  const dir = path.join(ROOT, input.projectId);
  const branch = `pixe/${input.projectId.slice(0, 8)}`;

  const ws: RepoWorkspace = {
    projectId: input.projectId,
    dir,
    posixDir: toPosix(dir),
    branch,
    baseBranch,
  };

  const alreadyCloned = await pathExists(path.join(dir, ".git"));

  if (!alreadyCloned) {
    await fs.mkdir(ROOT, { recursive: true });
    await fs.rm(dir, { recursive: true, force: true });

    // Clone via a workspace rooted at ROOT, since `dir` does not exist yet.
    const parent: RepoWorkspace = { ...ws, dir: ROOT, posixDir: toPosix(ROOT) };
    const cloned = await run(
      parent,
      `git clone --depth 50 ${JSON.stringify(input.repoUrl)} ${JSON.stringify(
        input.projectId
      )}`,
      { timeoutMs: 300_000 }
    );
    if (cloned.exitCode !== 0) {
      throw new Error(
        `Failed to clone ${input.repoUrl}: ${cloned.stderr || cloned.stdout}`
      );
    }

    await run(ws, `git config user.email "agent@pixe.local"`);
    await run(ws, `git config user.name "Pixe Agent"`);
    // Record where we started so diffs have a stable base.
    await run(ws, `git checkout -b ${branch}`);
  }

  return ws;
}

/** True when the checkout has no uncommitted changes. */
export async function isClean(ws: RepoWorkspace): Promise<boolean> {
  const res = await run(ws, `git status --porcelain`);
  return res.stdout.trim().length === 0;
}

/**
 * Stage everything and return the unified diff, so newly created files are
 * included (a plain `git diff` would omit them).
 */
export async function getDiff(ws: RepoWorkspace): Promise<string> {
  await run(ws, `git add -A`);
  const res = await run(ws, `git diff --cached`);
  return res.stdout;
}

/** Repo-relative paths of everything changed so far. */
export async function getChangedFiles(ws: RepoWorkspace): Promise<string[]> {
  await run(ws, `git add -A`);
  const res = await run(ws, `git diff --cached --name-only`);
  return res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Contents of every changed file, keyed by repo-relative path. */
export async function getChangedFileContents(
  ws: RepoWorkspace
): Promise<Record<string, string>> {
  const files = await getChangedFiles(ws);
  const out: Record<string, string> = {};
  for (const file of files) {
    try {
      out[file] = await readRepoFile(ws, file);
    } catch {
      // Deleted files have no content to show.
      out[file] = "";
    }
  }
  return out;
}

/**
 * Commit everything currently staged onto the working branch.
 *
 * The change is committed locally so the branch is a real, reviewable unit of
 * work — but it is never pushed. Publishing stays an explicit user decision.
 */
export async function commitAll(
  ws: RepoWorkspace,
  message: string
): Promise<{ committed: boolean; sha: string | null; detail: string }> {
  await run(ws, `git add -A`);

  const staged = await run(ws, `git diff --cached --name-only`);
  if (!staged.stdout.trim()) {
    return { committed: false, sha: null, detail: "nothing to commit" };
  }

  // Pass the message via stdin so quotes and newlines survive intact.
  const commit = await run(
    ws,
    `git commit -F - <<'PIXE_MSG_EOF'
${message}
PIXE_MSG_EOF`
  );
  if (commit.exitCode !== 0) {
    return {
      committed: false,
      sha: null,
      detail: commit.stderr || commit.stdout,
    };
  }

  const sha = await run(ws, `git rev-parse --short HEAD`);
  return {
    committed: true,
    sha: sha.stdout.trim() || null,
    detail: commit.stdout.trim(),
  };
}
