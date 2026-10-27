import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { tempDir } from "@/test/helpers";

import { descendantsOf, killProcessTree, listenersOnPort } from "./process-tree";

const BASH = process.env.PIXE_BASH ?? (process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(ok: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await ok()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return ok();
}

/**
 * A server several processes down: `npm run start` in the platform's shell
 * (the export check's shape), or bash -> a shell script -> node (the shape
 * that loses its Windows parent links under Git Bash).
 */
async function deepServer(shape: "npm" | "bash"): Promise<{ launcher: number; server: number; port: number }> {
  const dir = tempDir("process-tree");
  await fs.writeFile(
    path.join(dir, "server.mjs"),
    'import http from "node:http";\n' +
      'const s = http.createServer((q, r) => r.end("ok")).listen(0, () => console.log(`PORT ${s.address().port} PID ${process.pid}`));\n',
  );
  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "t", private: true, scripts: { start: "node ./server.mjs" } }));
  // Not exec'd: "; echo" keeps each shell alive as a parent, the way npm's are.
  await fs.writeFile(path.join(dir, "run.sh"), "node ./server.mjs; echo stopped\n");
  const child =
    shape === "npm"
      ? spawn("npm run start", { shell: true, cwd: dir, windowsHide: true })
      : spawn(BASH, ["-c", "bash ./run.sh; echo stopped"], { cwd: dir, windowsHide: true });
  child.stderr.on("data", () => {});
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 30_000);
    child.stdout.on("data", (d) => {
      out += d.toString();
      const m = /PORT (\d+) PID (\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ launcher: child.pid!, port: Number(m[1]), server: Number(m[2]) });
      }
    });
  });
}

describe("process tree", () => {
  it("follows children, and ignores a process that took a recycled pid", () => {
    const table = [
      { pid: 10, ppid: 1, created: 100 },
      { pid: 11, ppid: 10, created: 110 },
      { pid: 12, ppid: 11, created: 120 },
      { pid: 13, ppid: 12, created: 130 },
      // Started before 11 existed: its parent was an earlier process numbered 11.
      { pid: 14, ppid: 11, created: 50 },
      { pid: 20, ppid: 1, created: 100 },
    ];
    expect(descendantsOf(10, table).sort()).toEqual([11, 12, 13]);
    expect(descendantsOf(20, table)).toEqual([]);
  });

  it("never walks from a pid that has exited: its orphans may be anyone's", () => {
    // 30 is gone. 31 still names it as parent - it is someone's dev server
    // whose terminal was closed, and 30 is now just a number.
    const table = [
      { pid: 31, ppid: 30, created: 100 },
      { pid: 32, ppid: 31, created: 110 },
    ];
    expect(descendantsOf(30, table)).toEqual([]);
  });

  it("does not follow a link it cannot date, where the platform dates processes", () => {
    const table = [
      { pid: 10, ppid: 1, created: 100 },
      { pid: 11, ppid: 10 },
    ];
    expect(descendantsOf(10, table)).toEqual([]);
    // Where nothing is dated (ps on Linux and macOS), links are followed.
    expect(descendantsOf(10, [{ pid: 10, ppid: 1 }, { pid: 11, ppid: 10 }])).toEqual([11]);
  });

  it("leaves a stranger alone when handed a pid that has exited", async () => {
    // A process this test did not start a tree for: a stand-in for someone's server.
    const stranger = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { windowsHide: true });
    const gone = spawn(process.execPath, ["-e", ""], { windowsHide: true });
    await new Promise((r) => gone.on("exit", r));
    try {
      killProcessTree(gone.pid);
      expect(alive(stranger.pid!)).toBe(true);
    } finally {
      stranger.kill();
    }
  }, 60_000);

  it("stops a server several processes down under npm, given only the shell's pid", async () => {
    const { launcher, server, port } = await deepServer("npm");
    try {
      expect(listenersOnPort(port)).toContain(server);
      killProcessTree(launcher);
      expect(await until(() => !alive(server), 10_000)).toBe(true);
      expect(await until(() => listenersOnPort(port).length === 0, 10_000)).toBe(true);
    } finally {
      killProcessTree(launcher, { port });
    }
  }, 60_000);

  it("stops a server under bash by the port it listens on, where the parent links are lost", async () => {
    const { launcher, server, port } = await deepServer("bash");
    try {
      killProcessTree(undefined, { port });
      expect(await until(() => !alive(server), 10_000)).toBe(true);
    } finally {
      killProcessTree(launcher, { port });
    }
  }, 60_000);

  it("never stops the process that calls it", () => {
    killProcessTree(process.pid);
    expect(alive(process.pid)).toBe(true);
  });
});
