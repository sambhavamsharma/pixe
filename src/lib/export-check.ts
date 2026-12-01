import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import type { AppSpec } from "./app-spec/schema";
import { childEnv, failedToStart, SPAWN_RETRY_DELAYS_MS } from "./child-env";
import { killProcessTree } from "./process-tree";
import { envNames } from "./verification/checks-static";
import { runAcceptanceChecks } from "./verification/checks-acceptance";
import { runBrowserChecks } from "./verification/checks-browser";
import type { CheckResult, Evidence } from "./verification/types";
import { routesFromFiles } from "./routes";

/**
 * Does the export work without Pixe?
 *
 * The preview proves nothing about the download: it runs in a workspace with
 * Pixe's own template node_modules, a database Pixe created and an .env Pixe
 * wrote. So the archive's files are written to an empty directory and set up
 * exactly as its README tells a person to - npm install, copy .env.example,
 * create the database, build, start - and then tested: every page over HTTP
 * and in a browser, the app's own test suite, and the acceptance tests.
 *
 * Runs in the OS temp directory with a real install from the npm registry -
 * so it needs the network, and says so when it does not have it.
 */

/*
 * Commands run in the platform's own shell (cmd.exe on Windows), as the person
 * who downloads the project will run them - a script that only works under
 * bash fails here, not on their machine. It also keeps the process chain
 * native: under Git Bash the server lost its Windows parent links, and the
 * check left `next start` running after every export (src/lib/process-tree.ts).
 */
/*
 * Outside Pixe's repository on purpose. Inside it, Node and ESLint resolution
 * walk up into Pixe's own node_modules and config - a package the export forgot
 * to declare would still resolve, and Pixe's lint rules would fail its build.
 * A real npm install needs no junction, so the cross-drive limit does not apply.
 */
const ROOT = process.env.PIXE_EXPORT_CHECK_DIR ?? path.join(os.tmpdir(), "pixe-export-check");
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const BUILD_TIMEOUT_MS = 25 * 60 * 1000;
const START_TIMEOUT_MS = 3 * 60 * 1000;
const TEST_TIMEOUT_MS = 10 * 60 * 1000;
const LOG_CHARS = 6_000;

interface Ran {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/** Runs a step, retrying only if its process could not be started at all. */
async function run(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
  for (let attempt = 0; ; attempt += 1) {
    const r = await runOnce(command, cwd, env, timeoutMs);
    const retryIn = SPAWN_RETRY_DELAYS_MS[attempt];
    if (retryIn === undefined || !failedToStart(r.code, r.output, "")) return r;
    await new Promise((resolve) => setTimeout(resolve, retryIn));
  }
}

function runOnce(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, cwd, env, windowsHide: true });
    let output = "";
    const add = (d: Buffer) => {
      output += d.toString();
      if (output.length > 300_000) output = output.slice(-150_000);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => {
      killProcessTree(child.pid);
      resolve({ code: null, output, timedOut: true });
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, output: output + "\n" + e.message, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut: false });
    });
  });
}

/** A free TCP port, from the OS. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

const tail = (s: string) => (s.length > LOG_CHARS ? s.slice(-LOG_CHARS) : s);

function check(
  id: string,
  name: string,
  status: CheckResult["status"],
  message: string,
  started: number,
  evidence?: Evidence[],
  severity: CheckResult["severity"] = "blocking",
): CheckResult {
  return {
    id,
    category: id.startsWith("export:acceptance") ? "functional" : id === "export:build" || id === "export:install" ? "build" : "runtime",
    name,
    status,
    severity,
    message,
    ...(evidence?.length ? { evidence } : {}),
    repairable: false,
    durationMs: Date.now() - started,
  };
}

export interface ExportCheckOptions {
  projectId: string;
  /** The archive's files, exactly as the download would contain them. */
  files: Map<string, Buffer | string>;
  appSpec: AppSpec | null;
  log: (label: string, detail?: string) => Promise<void>;
  /** Keep the directory afterwards, for inspection. */
  keep?: boolean;
}

/** Runs the export end to end; every step is a check, and a step that fails stops the ones after it. */
export async function verifyExport(opts: ExportCheckOptions): Promise<{ checks: CheckResult[]; dir: string }> {
  const checks: CheckResult[] = [];
  const dir = path.join(ROOT, `${opts.projectId.replace(/[^\w-]/g, "").slice(0, 24)}-${Date.now().toString(36)}`);
  const stop = (from: string, why: string) => {
    for (const [id, name] of [
      ["export:install", "Installs from the registry (npm install)"],
      ["export:database", "Database set up from the README"],
      ["export:build", "Builds for production (npm run build)"],
      ["export:start", "Starts (npm start)"],
      ["export:routes", "Every page answers 200"],
      ["export:tests", "The app's own test suite passes"],
    ] as const) {
      if (!checks.some((c) => c.id === id) && id !== from) {
        checks.push({ id, category: "runtime", name, status: "skipped", severity: "blocking", message: why, skippedReason: why, repairable: false, durationMs: 0 });
      }
    }
  };

  let serverPid: number | undefined;
  let serverPort: number | undefined;
  try {
    await fs.mkdir(dir, { recursive: true });
    for (const [rel, content] of opts.files) {
      const abs = path.join(dir, rel);
      if (path.relative(dir, abs).startsWith("..")) continue;
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
    }

    // Nothing in the archive may be a secret or a database.
    const leaked = [...opts.files.keys()].filter((f) => /(^|\/)\.env(\.local|\.production)?$|\.db(-journal)?$|(^|\/)lib\/generated\//.test(f));
    checks.push(
      check(
        "export:contents",
        "Archive contains no secrets, databases or generated clients",
        leaked.length ? "failed" : "passed",
        leaked.length ? `The archive contains files it must not: ${leaked.join(", ")}` : `${opts.files.size} files; no .env, database or generated client`,
        Date.now(),
      ),
    );

    // Pixe's own configuration and credentials never reach the exported app's processes.
    const env = childEnv({ NEXT_TELEMETRY_DISABLED: "1", npm_config_fund: "false", npm_config_audit: "false" });

    await opts.log("Export check: npm install", "a clean install from the registry");
    let started = Date.now();
    const install = await run("npm install --no-audit --no-fund", dir, env, INSTALL_TIMEOUT_MS);
    if (install.code !== 0) {
      const offline = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|network/i.test(install.output);
      const noProcess = failedToStart(install.code, install.output, "");
      checks.push(
        check(
          "export:install",
          "Installs from the registry (npm install)",
          offline || noProcess ? "error" : "failed",
          install.timedOut
            ? "npm install timed out"
            : noProcess
              ? "npm install could not be started: the system could not create the process (0xC0000142)"
              : offline
                ? "npm install could not reach the registry"
                : `npm install failed (exit ${install.code})`,
          started,
          [{ kind: "log", text: tail(install.output) || "(no output)" }],
        ),
      );
      stop("export:install", "npm install did not succeed");
      return { checks, dir };
    }
    checks.push(check("export:install", "Installs from the registry (npm install)", "passed", "npm install succeeded", started));

    // Set up exactly as the README says: copy .env.example, fill what it asks for.
    const exampleRaw = (opts.files.get(".env.example") ?? "").toString();
    const runEnv: NodeJS.ProcessEnv = { ...env, NODE_ENV: "production", COOKIE_SECURE: "false" };
    if (exampleRaw) {
      const lines = exampleRaw.split(/\r?\n/).map((line) => {
        const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
        if (!m) return line;
        // Test values for this check only: a random secret, never a real one.
        if (m[1] === "SESSION_SECRET" && !m[2]) return `${m[1]}=${randomBytes(32).toString("hex")}`;
        return line;
      });
      await fs.writeFile(path.join(dir, ".env"), lines.join("\n"), "utf8");
      for (const name of envNames(lines.join("\n"))) {
        const v = new RegExp(`^${name}=(.*)$`, "m").exec(lines.join("\n"))?.[1];
        if (v) runEnv[name] = v;
      }
    }

    if (opts.files.has("prisma/schema.prisma")) {
      await opts.log("Export check: creating the database");
      started = Date.now();
      const db = await run("npx prisma db push", dir, runEnv, INSTALL_TIMEOUT_MS);
      if (db.code !== 0) {
        checks.push(check("export:database", "Database set up from the README", "failed", "npx prisma db push failed", started, [{ kind: "log", text: tail(db.output) }]));
        stop("export:database", "The database could not be created");
        return { checks, dir };
      }
      checks.push(check("export:database", "Database set up from the README", "passed", "npx prisma db push created the database", started));
    }

    await opts.log("Export check: npm run build");
    started = Date.now();
    const build = await run("npm run build", dir, runEnv, BUILD_TIMEOUT_MS);
    if (build.code !== 0) {
      const fonts = /Failed to fetch font|fonts\.googleapis\.com/i.test(build.output);
      checks.push(check("export:build", "Builds for production (npm run build)", fonts ? "error" : "failed", build.timedOut ? "npm run build timed out" : fonts ? "The build could not download its web fonts (network)" : "npm run build failed", started, [{ kind: "log", text: tail(build.output) }]));
      stop("export:build", "The production build did not succeed");
      return { checks, dir };
    }
    checks.push(check("export:build", "Builds for production (npm run build)", "passed", "npm run build succeeded", started));

    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    await opts.log("Export check: npm start", baseUrl);
    started = Date.now();
    const server = spawn(`npm run start -- -H 127.0.0.1 -p ${port}`, { shell: true, cwd: dir, env: runEnv, windowsHide: true });
    serverPid = server.pid;
    serverPort = port;
    let serverLog = "";
    server.stdout.on("data", (d) => (serverLog = (serverLog + d.toString()).slice(-50_000)));
    server.stderr.on("data", (d) => (serverLog = (serverLog + d.toString()).slice(-50_000)));
    let up = false;
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(baseUrl, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
        if (r.status > 0) {
          up = true;
          break;
        }
      } catch {
        // Not listening yet.
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
    if (!up) {
      checks.push(check("export:start", "Starts (npm start)", "failed", "The production server did not start", started, [{ kind: "log", text: tail(serverLog) }]));
      stop("export:start", "The production server did not start");
      return { checks, dir };
    }
    checks.push(check("export:start", "Starts (npm start)", "passed", `Serving at ${baseUrl}`, started));

    // Every static page, over HTTP.
    started = Date.now();
    const pageFiles = Object.fromEntries([...opts.files.keys()].map((k) => [k, ""]));
    const routes = routesFromFiles(pageFiles).map((r) => r.path);
    const broken: string[] = [];
    for (const route of routes) {
      try {
        const r = await fetch(baseUrl + route, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
        // A protected page redirecting to sign-in is correct, not broken.
        if (r.status !== 200 && !(r.status >= 300 && r.status < 400)) broken.push(`${route} -> ${r.status}`);
      } catch (e) {
        broken.push(`${route} -> ${(e as Error).message}`);
      }
    }
    checks.push(check("export:routes", "Every page answers 200", broken.length ? "failed" : "passed", broken.length ? `${broken.length} page(s) failed: ${broken[0]}` : `${routes.length} page(s) answer`, started, broken.length ? [{ kind: "http", text: broken.join("\n") }, { kind: "log", text: tail(serverLog) }] : undefined));

    // The app's own tests, as a user would run them.
    if (opts.files.has("tests/api.test.mjs")) {
      await opts.log("Export check: npm test");
      started = Date.now();
      const t = await run("npm test", dir, { ...runEnv, NODE_ENV: "test", BASE_URL: baseUrl }, TEST_TIMEOUT_MS);
      // TAP ("# pass 3") or Node's spec reporter ("ℹ pass 3"), whichever Node chose.
      const summary = /(?:#|ℹ) pass (\d+)[\s\S]*?(?:#|ℹ) fail (\d+)/.exec(t.output);
      checks.push(
        check(
          "export:tests",
          "The app's own test suite passes",
          t.code === 0 ? "passed" : "failed",
          summary ? `${summary[1]} passed, ${summary[2]} failed` : t.code === 0 ? "npm test passed" : "npm test failed",
          started,
          [{ kind: "command-output", text: tail(t.output) }],
        ),
      );
    } else {
      checks.push({ id: "export:tests", category: "functional", name: "The app's own test suite passes", status: "skipped", severity: "info", message: "This project has no test suite (a site of pages)", skippedReason: "no tests", repairable: false, durationMs: 0 });
    }

    // In a browser: pages run without throwing, and the app does what it is for.
    const dummySandbox = { internalPort: port, files: { read: async () => "" }, commands: { run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) } };
    const target = { projectId: opts.projectId, sandbox: dummySandbox, previewUrl: baseUrl, files: {}, settleMs: 1500, appSpec: opts.appSpec };
    const publicRoutes = routes.filter((r) => !(opts.appSpec?.auth.required && opts.appSpec.entities.some((e) => r.startsWith(`/${e.plural}`))));
    for (const c of await runBrowserChecks(target, { routes: publicRoutes, extended: false })) {
      checks.push({ ...c, id: `export:${c.id}`, name: `Exported: ${c.name}` });
    }
    if (opts.appSpec?.kind === "fullstack") {
      await opts.log("Export check: acceptance tests in a browser");
      for (const c of await runAcceptanceChecks(target)) {
        checks.push({ ...c, id: `export:${c.id}`, name: `Exported: ${c.name}` });
      }
    }
    return { checks, dir };
  } finally {
    // By pid and by port: the server is several processes down, under npm.
    killProcessTree(serverPid, { port: serverPort });
    if (!opts.keep) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
    }
  }
}
