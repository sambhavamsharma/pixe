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

    /*
     * Cut the working branch from the base that was asked for, rather than
     * from wherever the remote's HEAD happens to point.
     *
     * A clone checks out the remote's default branch, which is not always the
     * base: a repository whose default is still "master" while the base is
     * "main", a team working off "develop", or a bare remote whose HEAD was
     * never set - where the clone lands on a detached HEAD with an empty
     * working tree, and every tool that follows sees no files at all.
     */
    const onBase = await run(ws, `git checkout ${JSON.stringify(baseBranch)}`);
    if (onBase.exitCode !== 0) {
      const head = await run(ws, `git rev-parse --abbrev-ref HEAD`);
      console.warn(
        `[repo] could not check out ${baseBranch} in ${input.repoUrl}; ` +
          `branching from ${head.stdout.trim() || "the cloned HEAD"} instead`
      );
    }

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

/**
 * Whether the branch is actually in a mergeable, coherent state.
 *
 * The repo's own tests say the code works; none of them say the branch can be
 * landed. A run can finish green having left conflict markers in a file, an
 * interrupted merge in .git, or a change that cleanly passes locally and
 * conflicts with the base branch the moment anyone tries to merge it. These are
 * the checks a reviewer would run before pressing the button, and they are
 * deterministic, so they belong here rather than in a prompt.
 */
export interface IntegrationReport {
  passed: boolean;
  report: string;
  /** Set when the base branch could not be fetched, so merging is untested. */
  mergeUntested: boolean;
}

/** Text files, with a size bound - a minified bundle is not worth scanning. */
const SCANNABLE = /\.(ts|tsx|js|jsx|mjs|cjs|json|css|scss|html|md|mdx|ya?ml|toml|py|rb|go|rs|java|kt|php|c|h|cpp|hpp|cs|sql|sh|txt)$/i;

export async function runIntegrationChecks(
  ws: RepoWorkspace
): Promise<IntegrationReport> {
  const problems: string[] = [];
  const notes: string[] = [];
  let mergeUntested = false;

  // 1) An operation left half-finished. Everything below would be misleading.
  for (const [file, what] of [
    ["MERGE_HEAD", "a merge"],
    ["REBASE_HEAD", "a rebase"],
    ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ] as const) {
    if (await pathExists(path.join(ws.dir, ".git", file))) {
      problems.push(
        `${what} is still in progress in this checkout (.git/${file} exists). ` +
          `Finish or abort it before the branch can be used.`
      );
    }
  }

  // 2) Unmerged index entries - a conflict that was never resolved.
  const unmerged = await run(ws, `git ls-files -u`);
  if (unmerged.stdout.trim()) {
    const files = [
      ...new Set(
        unmerged.stdout
          .split("\n")
          .map((line) => line.split("\t")[1])
          .filter(Boolean)
      ),
    ];
    problems.push(
      `These paths are still marked as conflicted in the index:\n` +
        files.map((f) => `  ${f}`).join("\n")
    );
  }

  // 3) Conflict markers left in the working tree. `git diff --check` finds
  //    them in the diff; this also catches a marker in a line nobody touched.
  await run(ws, `git add -A`);
  const changed = await getChangedFiles(ws);
  const marked: string[] = [];
  for (const file of changed) {
    if (!SCANNABLE.test(file)) continue;
    let content: string;
    try {
      content = await readRepoFile(ws, file);
    } catch {
      continue;
    }
    if (/^(<{7}|={7}|>{7})(\s|$)/m.test(content)) marked.push(file);
  }
  if (marked.length) {
    problems.push(
      `These files still contain merge conflict markers ` +
        `(<<<<<<<, =======, >>>>>>>):\n` +
        marked.map((f) => `  ${f}`).join("\n")
    );
  }

  // 4) Whitespace damage and markers inside the diff itself.
  const check = await run(ws, `git diff --cached --check`);
  if (check.exitCode !== 0 && check.stdout.trim()) {
    problems.push(`git diff --check reported:\n${truncate(check.stdout, 1500)}`);
  }

  // 5) Does this branch still merge into the base? A change can pass every
  //    test locally and still be unlandable, which is what the user sees.
  const fetched = await run(
    ws,
    `git fetch --depth 50 origin ${ws.baseBranch}`,
    { timeoutMs: 120_000 }
  );
  if (fetched.exitCode !== 0) {
    mergeUntested = true;
    notes.push(
      `Could not fetch origin/${ws.baseBranch}, so the merge was not tested ` +
        `(offline or no remote access).`
    );
  } else {
    // Commit first: merge-tree compares commits, and the work is uncommitted.
    const head = await run(ws, `git stash create`);
    const ours = head.stdout.trim() || "HEAD";
    const merge = await run(
      ws,
      `git merge-tree --write-tree --name-only ${ours} FETCH_HEAD`
    );
    if (merge.exitCode === 1) {
      /*
       * Exit 1 means conflicts. The output is the tree oid, then the
       * conflicted paths, then a blank line and git's own running commentary
       * ("Auto-merging x", "CONFLICT (content): ..."). Only the paths are
       * wanted, so stop at the blank line.
       */
      const lines = merge.stdout.split("\n").slice(1);
      const blank = lines.findIndex((line) => !line.trim());
      const conflicts = (blank === -1 ? lines : lines.slice(0, blank)).filter(
        Boolean
      );
      problems.push(
        `This branch does not merge cleanly into ${ws.baseBranch}. ` +
          `Conflicting paths:\n` +
          conflicts.map((f) => `  ${f}`).join("\n") +
          `\nRebase onto origin/${ws.baseBranch} and resolve them.`
      );
    } else if (merge.exitCode > 1) {
      mergeUntested = true;
      notes.push(`git merge-tree could not run: ${merge.stderr.trim()}`);
    }
  }

  const passed = problems.length === 0;
  const report = passed
    ? [
        `INTEGRATION OK — no conflict markers, no unmerged paths, nothing ` +
          `half-applied` +
          (mergeUntested ? "" : `, and the branch merges cleanly into ${ws.baseBranch}`) +
          `.`,
        ...notes,
      ].join("\n")
    : [
        `INTEGRATION FAILED — fix the following, then check again:`,
        ...problems.map((p) => `\n${p}`),
        ...notes,
      ].join("\n");

  return { passed, report, mergeUntested };
}
