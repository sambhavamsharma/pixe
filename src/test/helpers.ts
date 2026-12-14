import { execSync, spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Shared fixtures for integration tests.
 *
 * Not a test file itself (vitest only collects *.test.ts), so it can be
 * imported by several.
 */

const BASH = process.env.PIXE_BASH ?? (process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash");

export function tempDir(prefix: string): string {
  return fsSync.mkdtempSync(path.join(os.tmpdir(), `pixe-${prefix}-`));
}

/**
 * A sandbox backed by a plain directory - the same surface the local sandbox
 * gives the agents, with /home/user remapped onto `dir` and commands run
 * through bash, rejecting on a non-zero exit exactly as the real one does.
 */
export function dirSandbox(dir: string, internalPort = 0) {
  const posix = dir.replace(/\\/g, "/");
  const resolve = (p: string) => {
    const rel = p.replace(/^\/home\/user\/?/, "").replace(/^\/+/, "");
    const abs = path.join(dir, rel);
    if (path.relative(dir, abs).startsWith("..")) throw new Error(`escapes: ${p}`);
    return abs;
  };
  return {
    sandboxId: `test:${dir}`,
    internalPort,
    setTimeout() {},
    getHost: () => `localhost:${internalPort}`,
    files: {
      read: (p: string) => fs.readFile(resolve(p), "utf8"),
      write: async (p: string, c: string) => {
        const abs = resolve(p);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, c, "utf8");
      },
      writeBinary: async (p: string, c: Uint8Array) => {
        const abs = resolve(p);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, c);
      },
    },
    commands: {
      run: (command: string) =>
        new Promise<{ stdout: string; stderr: string; exitCode: number }>((res, rej) => {
          const child = spawn(BASH, ["-c", command.split("/home/user").join(posix)], { cwd: dir });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (d) => (stdout += d.toString()));
          child.stderr.on("data", (d) => (stderr += d.toString()));
          child.on("error", rej);
          child.on("close", (code) => {
            const exitCode = code ?? 1;
            if (exitCode === 0) res({ stdout, stderr, exitCode });
            else rej(Object.assign(new Error(`exit ${exitCode}: ${stderr || stdout}`), { stdout, stderr, exitCode }));
          });
        }),
    },
  };
}

export async function writeTree(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf8");
  }
}

/**
 * A throwaway SQLite database with the current schema, for tests that touch
 * Prisma. Vitest does not load .env, so DATABASE_URL is set here - and must
 * be set before anything imports @/lib/db, which is why callers import their
 * modules dynamically after calling this.
 */
export function useTempDatabase(): string {
  const dir = tempDir("db");
  const file = path.join(dir, "test.db");
  // The Prisma schema engine on Windows expects the SQLite file to exist.
  fsSync.writeFileSync(file, "");
  const url = `file:${file.replace(/\\/g, "/")}`;
  execSync("npx prisma db push --skip-generate", {
    cwd: path.resolve(__dirname, "../.."),
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
  process.env.DATABASE_URL = url;
  return url;
}
