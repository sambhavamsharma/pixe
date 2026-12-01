/**
 * Run the eval set (src/evals/tasks.ts) and write a scored report.
 *
 *   npm run eval -- --mode replay                      every task with a cassette, free
 *   npm run eval -- --mode record --tasks repo-add-function,web-bakery
 *   npm run eval -- --mode live --label baseline
 *   npm run eval -- --mode live --label no-runtime-rules --ablate runtime-execution-strict-rules
 *   npm run eval -- --sections                         prompt sections that can be ablated
 *   npm run eval -- --compare evals/results/a.json evals/results/b.json
 *
 * live/record use the provider from your Settings (read from prisma/dev.db,
 * never copied anywhere but the eval database), or --user <id> to pick whose.
 * Each run uses its own database (.local-sandbox/evals/eval.db, created fresh)
 * so nothing it does lands in your projects. A live website task costs
 * roughly 15-40 requests: on OpenRouter's free tier (50 a day) record one or
 * two tasks per day, then replay them as often as you like.
 *
 * Results go to evals/results/<time>-<label>.{json,md}; cassettes to
 * evals/cassettes/<task>.jsonl.
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};
const flag = (name: string) => argv.includes(`--${name}`);

const root = process.cwd();
const evalDir = path.join(root, ".local-sandbox", "evals");
const resultsDir = path.join(root, "evals", "results");
const cassetteDir = path.join(root, "evals", "cassettes");

if (flag("compare")) {
  const [a, b] = argv.slice(argv.indexOf("--compare") + 1, argv.indexOf("--compare") + 3);
  const { compareResults } = await import("../src/evals/runner.ts");
  console.log(compareResults(JSON.parse(fs.readFileSync(a, "utf8")).results, JSON.parse(fs.readFileSync(b, "utf8")).results));
  process.exit(0);
}

if (flag("sections")) {
  const prompts = await import("../src/prompt-website.ts");
  const repoPrompts = await import("../src/prompt.ts");
  const { promptSections } = await import("../src/lib/prompt-ablation.ts");
  for (const [name, value] of Object.entries({ ...prompts, ...repoPrompts })) {
    if (typeof value !== "string") continue;
    const sections = promptSections(value);
    if (!sections.length) continue;
    console.log(`\n${name} (${value.length} chars)`);
    for (const s of sections) console.log(`  ${s.id.padEnd(48)} ${String(s.chars).padStart(6)} chars`);
  }
  process.exit(0);
}

const mode = (arg("mode") ?? "replay") as "live" | "record" | "replay";
if (!["live", "record", "replay"].includes(mode)) throw new Error(`--mode must be live, record or replay`);
const label = arg("label") ?? mode;

/* The environment, before anything that reads it at import (T12). */
fs.mkdirSync(evalDir, { recursive: true });
const dbFile = path.join(evalDir, "eval.db");
const dbUrl = `file:${dbFile.split(path.sep).join("/")}`;
const devDbUrl = `file:${path.join(root, "prisma", "dev.db").split(path.sep).join("/")}`;

let provider: import("../src/evals/runner.ts").EvalProvider | undefined;
if (mode !== "replay") {
  // Read the provider from your real Settings before switching databases.
  const { PrismaClient } = await import("../src/generated/client.ts");
  const dev = new PrismaClient({ datasourceUrl: devDbUrl });
  const userId = arg("user");
  const row = userId ? await dev.settings.findUnique({ where: { userId } }) : await dev.settings.findFirst({ orderBy: { updatedAt: "desc" } });
  await dev.$disconnect();
  if (!row) throw new Error("No Settings row in prisma/dev.db - set up a provider in Pixe first, or pass --user.");
  provider = {
    provider: row.provider,
    baseUrl: row.baseUrl ?? "",
    apiKeys: row.apiKeys ?? row.apiKey ?? "",
    reasoningModel: row.reasoningModel ?? "",
    codingModel: row.codingModel ?? "",
    utilityModel: row.utilityModel ?? "",
    visionModel: row.visionModel,
  };
}

if (!flag("keep-db")) fs.rmSync(dbFile, { force: true });
execSync("npx prisma db push --skip-generate", { env: { ...process.env, DATABASE_URL: dbUrl }, stdio: "pipe" });

Object.assign(process.env, {
  DATABASE_URL: dbUrl,
  SANDBOX_PROVIDER: process.env.SANDBOX_PROVIDER ?? "local",
  PIXE_TRACE_DIR: path.join(evalDir, "traces"),
  PIXE_CHECKPOINT_DIR: path.join(evalDir, "checkpoints"),
  PIXE_ALLOW_QUESTIONS: "false",
  PIXE_NO_EXTERNAL_SERVICES: "true",
  PIXE_LESSONS: flag("lessons") ? "on" : "off",
  ...(mode === "replay" ? { PROVIDER_MIN_INTERVAL_MS: "0" } : {}),
  ...(arg("ablate") ? { PIXE_PROMPT_ABLATE: arg("ablate") } : {}),
});

const { EVAL_TASKS } = await import("../src/evals/tasks.ts");
const { runEvalTask, resultsTable } = await import("../src/evals/runner.ts");

const wanted = arg("tasks")?.split(",").map((s) => s.trim()).filter(Boolean);
let tasks = wanted ? EVAL_TASKS.filter((t) => wanted.includes(t.id)) : EVAL_TASKS;
if (wanted && tasks.length !== wanted.length) {
  throw new Error(`Unknown task: ${wanted.filter((w) => !EVAL_TASKS.some((t) => t.id === w)).join(", ")}`);
}
if (mode === "replay" && !wanted) tasks = tasks.filter((t) => fs.existsSync(path.join(cassetteDir, `${t.id}.jsonl`)));
if (!tasks.length) {
  console.log(mode === "replay" ? "No cassettes yet. Record some first: npm run eval -- --mode record --tasks repo-add-function" : "No tasks.");
  process.exit(0);
}

const results = [];
for (const task of tasks) {
  console.log(`\n▶ ${task.id} (${mode})`);
  const r = await runEvalTask(task, {
    mode,
    provider,
    cassetteDir,
    workRoot: path.join(evalDir, "repos"),
    fast: flag("fast"),
  });
  console.log(`  ${r.passed ? "pass" : "FAIL"} · ${r.outcome ?? "no reply"} · ${r.metrics.modelCalls} model calls · ${r.divergences.length} divergences`);
  results.push(r);
}

fs.mkdirSync(resultsDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const base = path.join(resultsDir, `${stamp}-${label.replace(/[^a-z0-9-]/gi, "-")}`);
const meta = { label, mode, ablate: arg("ablate") ?? null, lessons: flag("lessons"), at: new Date().toISOString() };
fs.writeFileSync(`${base}.json`, JSON.stringify({ ...meta, results }, null, 2));
fs.writeFileSync(`${base}.md`, `# Eval: ${label}\n\n${JSON.stringify(meta)}\n\n${resultsTable(results)}\n`);
console.log(`\n${resultsTable(results)}\n\nWritten to ${base}.md`);
process.exit(0);
