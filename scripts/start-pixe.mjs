#!/usr/bin/env node
/*
 * Runs Pixe the way it is meant to be used day to day: a production build of
 * the web server, plus the worker process that runs builds (src/worker/).
 *
 *   npm run pixe              build if the code changed since the last build, then start
 *   npm run pixe -- --build   always build first
 *
 * Why not `npm run dev`: the dev server reloads server code whenever a file
 * changes - including mid-build - and its Turbopack mode leaked into every
 * generated site's preview and crashed them (CONTEXT.md, T25). Development of
 * Pixe itself still uses `npm run dev` (with `npm run worker` alongside, or
 * the worker that starts inside the dev server on its own).
 *
 * The web server only answers this computer (127.0.0.1). The worker is
 * restarted if it exits unexpectedly; jobs it was running are picked up again.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const PORT = process.env.PORT ?? "3001";
const forceBuild = process.argv.includes("--build");
const windows = process.platform === "win32";

function newestMtime(target) {
  let newest = 0;
  const stack = [target];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (/node_modules|\.next|generated/.test(path.basename(p))) continue;
      for (const e of fs.readdirSync(p)) stack.push(path.join(p, e));
    } else if (st.mtimeMs > newest) newest = st.mtimeMs;
  }
  return newest;
}

function needsBuild() {
  if (forceBuild) return true;
  const stamp = path.join(root, ".next", "BUILD_ID");
  if (!fs.existsSync(stamp)) return true;
  const built = fs.statSync(stamp).mtimeMs;
  const sources = ["src", "public", "package.json", "next.config.ts", "prisma/schema.prisma"].map((p) => path.join(root, p));
  return Math.max(...sources.map(newestMtime)) > built;
}

function run(cmd, args, opts = {}) {
  return spawn(cmd, args, { cwd: root, stdio: "inherit", shell: windows, ...opts });
}

function runToEnd(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const child = run(cmd, args, opts);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} exited with ${code}`))));
  });
}

const children = new Set();
let stopping = false;

function keep(name, cmd, args, env) {
  let restarts = 0;
  const start = () => {
    const child = run(cmd, args, { env: { ...process.env, ...env } });
    children.add(child);
    child.on("exit", (code) => {
      children.delete(child);
      if (stopping) return;
      restarts += 1;
      if (restarts > 10) {
        console.error(`[pixe] ${name} keeps exiting (last code ${code}); giving up.`);
        shutdown(1);
        return;
      }
      const wait = Math.min(30_000, 1000 * 2 ** restarts);
      console.error(`[pixe] ${name} exited (code ${code}); restarting in ${wait / 1000}s.`);
      setTimeout(start, wait);
    });
  };
  start();
}

function shutdown(code = 0) {
  stopping = true;
  for (const child of children) child.kill("SIGINT");
  setTimeout(() => process.exit(code), 3000).unref();
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

if (needsBuild()) {
  console.log("[pixe] building (the code changed since the last build) ...");
  await runToEnd("npx", ["next", "build"]);
}

console.log(`[pixe] starting on http://localhost:${PORT} with a separate worker`);
// PIXE_WORKER=external: the web server leaves the job queue to the worker below.
keep("web server", "npx", ["next", "start", "-H", "127.0.0.1", "-p", PORT], { PIXE_WORKER: "external", NODE_ENV: "production" });
keep("worker", "npx", ["tsx", "--env-file=.env", "src/worker/index.ts"], {});
