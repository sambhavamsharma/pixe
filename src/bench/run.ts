/*
 * Pixe Bench: run fixed tasks through the real entry point and score them.
 *
 *   npm run bench -- --model pixe-qwen3:4b
 *   npm run bench -- --provider openrouter --model nvidia/x:free --key sk-or-...
 *   npm run bench -- --only chat            (a mode, or task ids, comma-separated)
 *
 * Everything runs in a throwaway database: your projects, settings and keys
 * are never read or written. Results go to bench/results/.
 *
 * No static imports of the app here - the environment has to be in place
 * before any of it loads (sandbox.ts and others read it at import time).
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const root = process.cwd();
  // The real configuration - the same .env the app runs with - so the bench
  // measures Pixe as shipped, not a tuned copy of it.
  try {
    (await import("dotenv")).config({ path: path.join(root, ".env") });
  } catch {
    // No .env: defaults apply.
  }

  const provider = arg("provider") ?? "ollama";
  const model = arg("model") ?? "pixe-qwen3:4b";
  const baseUrl = arg("base-url");
  const key = arg("key") ?? (provider === "openrouter" ? process.env.OPENROUTER_API_KEY : undefined);
  const only = (arg("only") ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  // A database of its own.
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixe-bench-db-"));
  const dbUrl = `file:${path.join(dbDir, "bench.db").split(path.sep).join("/")}`;
  execSync("npx prisma db push --skip-generate", { cwd: root, env: { ...process.env, DATABASE_URL: dbUrl }, stdio: "pipe" });
  process.env.DATABASE_URL = dbUrl;
  process.env.SANDBOX_PROVIDER = "local";
  process.env.PIXE_CHECKPOINT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pixe-bench-blobs-"));

  const prisma = (await import("@/lib/db")).default;
  const { runProjectTask } = await import("@/agent");
  const { hasBackgroundWork, requestCancel } = await import("@/lib/run-context");
  const { stopPreviewServer, workspaceFor } = await import("@/inngest/sandbox");
  const { TASKS } = await import("./tasks");

  const userId = "pixe-bench";
  await prisma.settings.create({
    data: {
      userId,
      provider,
      baseUrl: baseUrl ?? null,
      apiKeys: key ?? null,
      reasoningModel: model,
      codingModel: model,
      utilityModel: model,
    },
  });

  const tasks = TASKS.filter((t) => !only.length || only.includes(t.id) || only.includes(t.mode));
  const config = {
    provider,
    model,
    AGENT_MAX_ITER: process.env.AGENT_MAX_ITER ?? "(code default)",
    ENABLE_PLAN_PASS: process.env.ENABLE_PLAN_PASS ?? "(code default)",
    ENABLE_DESIGN_PASS: process.env.ENABLE_DESIGN_PASS ?? "(code default)",
    machine: `${os.cpus()[0]?.model ?? "?"}, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
  };
  console.log(`\nPixe Bench - ${tasks.length} task(s) on ${provider}/${model}\n`);

  const results: {
    id: string;
    mode: string;
    title: string;
    pass: boolean;
    score: string;
    seconds: number;
    timedOut: boolean;
    checks: { name: string; pass: boolean; detail?: string }[];
  }[] = [];

  for (const task of tasks) {
    const started = Date.now();
    const project = await prisma.project.create({ data: { name: task.id, userId, mode: task.mode } });
    const setup = (await task.setup?.(prisma, project.id)) ?? {};
    if (setup.repoUrl) await prisma.project.update({ where: { id: project.id }, data: { repoUrl: setup.repoUrl, baseBranch: "main" } });

    console.log(`- ${task.id}: ${task.title}`);
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      requestCancel(project.id);
    }, task.timeoutMs);

    for (const value of task.messages) {
      if (timedOut) break;
      await prisma.message.create({ data: { projectId: project.id, role: "USER", type: "RESULT", content: value } });
      try {
        await runProjectTask({ projectId: project.id, value });
      } catch (e) {
        console.log(`    run threw: ${(e as Error).message.slice(0, 200)}`);
      }
      // A website build keeps verifying after its result is shown; its
      // verdict is part of the score, and the next task must not overlap it.
      while (hasBackgroundWork(project.id) && !timedOut) await new Promise((r) => setTimeout(r, 2000));
    }
    clearTimeout(deadline);

    const live = await prisma.project.findUnique({ where: { id: project.id }, select: { liveSandboxUrl: true } });
    const frag = await prisma.fragment.findFirst({ where: { message: { projectId: project.id } }, orderBy: { createdAt: "desc" }, select: { sandboxUrl: true } });
    const repoDir = task.mode === "repo" ? path.join(root, ".workspaces", project.id) : null;

    let checks: { name: string; pass: boolean; detail?: string }[];
    try {
      checks = await task.score({
        prisma: prisma as never,
        projectId: project.id,
        sandboxUrl: frag?.sandboxUrl ?? live?.liveSandboxUrl ?? null,
        repoDir,
      });
    } catch (e) {
      checks = [{ name: "scoring", pass: false, detail: (e as Error).message }];
    }
    if (timedOut) checks.unshift({ name: "finished within the time limit", pass: false, detail: `${task.timeoutMs / 60_000} min` });

    const passed = checks.filter((c) => c.pass).length;
    const pass = checks.every((c) => c.pass);
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({ id: task.id, mode: task.mode, title: task.title, pass, score: `${passed}/${checks.length}`, seconds, timedOut, checks });
    console.log(`    ${pass ? "PASS" : "FAIL"}  ${passed}/${checks.length} checks, ${seconds}s`);
    for (const c of checks) if (!c.pass) console.log(`      x ${c.name}${c.detail ? ` - ${c.detail.replace(/\s+/g, " ").slice(0, 160)}` : ""}`);

    if (task.mode === "website" && process.env.SANDBOX_PROVIDER === "local") {
      await stopPreviewServer(project.id).catch(() => {});
      // Windows holds a just-stopped server's files for a moment. A leftover
      // workspace is litter, not a reason to lose the rest of the run.
      const dir = workspaceFor(project.id).dir;
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      } catch (e) {
        console.log(`    (could not remove ${dir}: ${(e as Error).message.split("\n")[0]} - delete it by hand)`);
      }
    }
  }

  // Report.
  const outDir = path.join(root, "bench", "results");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const slug = `${provider}-${model}`.replace(/[^a-z0-9.-]+/gi, "_");
  const report = { date: new Date().toISOString(), config, results };
  fs.writeFileSync(path.join(outDir, `${stamp}-${slug}.json`), JSON.stringify(report, null, 2));

  const lines = [
    `# Pixe Bench - ${provider} / ${model}`,
    "",
    `${results.filter((r) => r.pass).length} of ${results.length} tasks passed, ${new Date().toISOString().slice(0, 10)}.`,
    "",
    "| Task | Mode | Result | Checks | Time |",
    "|---|---|---|---|---|",
    ...results.map((r) => `| ${r.title} | ${r.mode} | ${r.pass ? "pass" : r.timedOut ? "timed out" : "fail"} | ${r.score} | ${r.seconds}s |`),
    "",
    "Configuration: " + Object.entries(config).map(([k, v]) => `${k}=${v}`).join(", "),
  ];
  fs.writeFileSync(path.join(outDir, `${stamp}-${slug}.md`), lines.join("\n") + "\n");
  console.log("\n" + lines.join("\n") + "\n");

  await prisma.$disconnect();
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
