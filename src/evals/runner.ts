import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { runProjectTask } from "@/agent";
import { readTraceFile, summarizeTrace, traceFile } from "@/lib/call-trace";
import prisma from "@/lib/db";
import { Cassette, cassetteFromTrace, registerReplay, unregisterReplay, type Divergence } from "@/lib/replay";
import { backgroundSettled } from "@/lib/run-context";

import type { Assertion, EvalTask } from "./tasks";

/**
 * Runs eval tasks (src/evals/tasks.ts) through the real entry point,
 * runProjectTask, and scores them on what is on disk afterwards.
 *
 *   live    - against the configured provider.
 *   record  - the same, and the run's trace is kept as the task's cassette.
 *   replay  - no provider at all: the cassette answers every model call
 *             (src/lib/replay.ts). Free, so a harness change can be checked
 *             as often as needed - but only faithful while the harness asks
 *             the same questions; every difference is reported in
 *             `divergences`, and a run that diverged is a reason to record
 *             again, not a result.
 *
 * Nobody can answer a question here, so askUser is switched off, and the
 * online extras (component search, photos) are off so a replay meets the
 * same world the recording did. Callers set the environment
 * (scripts/eval.mts does); runEvalTask checks it.
 */

export interface EvalProvider {
  provider: string;
  baseUrl: string;
  apiKeys: string;
  reasoningModel: string;
  codingModel: string;
  utilityModel: string;
  visionModel?: string | null;
}

export interface EvalRunOptions {
  mode: "live" | "record" | "replay";
  /** Required for live and record. */
  provider?: EvalProvider;
  cassetteDir: string;
  /** Where fixture repositories are created. */
  workRoot: string;
  userId?: string;
  fast?: boolean;
}

export interface AssertionResult {
  assertion: Assertion;
  passed: boolean;
  note?: string;
}

export interface EvalResult {
  taskId: string;
  mode: EvalRunOptions["mode"];
  /** Finished with a result and every assertion passed. */
  passed: boolean;
  outcome: string | null;
  verification: string | null;
  assertions: AssertionResult[];
  metrics: {
    modelCalls: number;
    requests: number;
    tokensIn: number;
    estTokensIn: number;
    tokensOut: number;
    maxPromptTokens: number;
    toolCalls: number;
    toolErrors: number;
    reminders: number;
    pruned: number;
    repairedCalls: number;
    droppedCalls: number;
    historyTrims: number;
    durationMs: number;
  };
  divergences: Divergence[];
  error?: string;
}

export const ENV_FOR_EVALS = { PIXE_ALLOW_QUESTIONS: "false", PIXE_NO_EXTERNAL_SERVICES: "true" } as const;

const replayHost = (taskId: string) => `replay-${taskId.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}.invalid`;

/** A small git repository holding the fixture on main, as a file:// URL a clone accepts. */
export function makeFixtureRepo(task: EvalTask, root: string): string {
  const dir = path.join(root, `${task.id}-${Date.now().toString(36)}`);
  const work = path.join(dir, "work");
  fs.mkdirSync(work, { recursive: true });
  const git = (args: string[], cwd: string) =>
    execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  git(["init", "-q", "-b", "main"], work);
  for (const [file, content] of Object.entries(task.fixture ?? {})) {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), content);
  }
  git(["add", "-A"], work);
  git(["-c", "user.name=Pixe eval", "-c", "user.email=eval@pixe.invalid", "commit", "-q", "-m", "fixture"], work);
  git(["clone", "-q", "--bare", work, path.join(dir, "origin.git")], dir);
  return "file:///" + path.join(dir, "origin.git").split(path.sep).join("/").replace(/^\/+/, "");
}

async function settingsFor(userId: string, provider: EvalProvider) {
  const data = {
    provider: provider.provider,
    baseUrl: provider.baseUrl,
    apiKeys: provider.apiKeys,
    reasoningModel: provider.reasoningModel,
    codingModel: provider.codingModel,
    utilityModel: provider.utilityModel,
    visionModel: provider.visionModel ?? null,
  };
  await prisma.settings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

const OUTCOME_RANK: Record<string, number> = { failed: 0, incomplete: 1, verified_with_warnings: 2, verified: 3 };

function writtenFiles(liveFiles: string | null, fragmentFiles: unknown): Record<string, string> {
  let live: Record<string, string> = {};
  try {
    live = liveFiles ? (JSON.parse(liveFiles) as Record<string, string>) : {};
  } catch {
    live = {};
  }
  const frag = fragmentFiles && typeof fragmentFiles === "object" ? (fragmentFiles as Record<string, string>) : {};
  return { ...frag, ...live };
}

const routeFile = (route: string) => {
  const segs = route.replace(/^\/+|\/+$/g, "");
  const groups = "(\\([^)]+\\)/)*";
  return new RegExp(`^(src/)?app/${groups}${segs ? segs.split("/").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(`/${groups}`) + "/" : ""}${groups}page\\.(t|j)sx?$`);
};

const lf = (s: string) => s.replace(/\r\n/g, "\n");

export function checkAssertions(
  task: EvalTask,
  ctx: { files: Record<string, string>; verification: string | null; workspace: string | null },
): AssertionResult[] {
  return task.assertions.map((a): AssertionResult => {
    switch (a.kind) {
      case "route": {
        const re = routeFile(a.path);
        const hit = Object.keys(ctx.files).some((f) => re.test(f.replace(/\\/g, "/")));
        return { assertion: a, passed: hit, note: hit ? undefined : `no page for ${a.path}` };
      }
      case "text": {
        const re = new RegExp(a.pattern, a.flags);
        const hit = Object.entries(ctx.files).find(([, c]) => re.test(c));
        return { assertion: a, passed: Boolean(hit), note: hit ? hit[0] : "no written file matches" };
      }
      case "minFiles": {
        const n = Object.keys(ctx.files).length;
        return { assertion: a, passed: n >= a.count, note: `${n} files` };
      }
      case "verification": {
        const ok = ctx.verification != null && (OUTCOME_RANK[ctx.verification] ?? -1) >= OUTCOME_RANK[a.atLeast];
        return { assertion: a, passed: ok, note: ctx.verification ?? "never verified" };
      }
      case "command": {
        if (!ctx.workspace) return { assertion: a, passed: false, note: "no workspace" };
        try {
          execSync(a.run, { cwd: ctx.workspace, stdio: "pipe", timeout: 60_000, windowsHide: true });
          return { assertion: a, passed: true };
        } catch (e) {
          const out = e as { stdout?: Buffer; stderr?: Buffer; status?: number };
          return { assertion: a, passed: false, note: `exit ${out.status ?? "?"}: ${String(out.stderr ?? out.stdout ?? "").slice(0, 300)}` };
        }
      }
      case "fileContains":
      case "fileLacks": {
        if (!ctx.workspace) return { assertion: a, passed: false, note: "no workspace" };
        let text = "";
        try {
          text = fs.readFileSync(path.join(ctx.workspace, a.file), "utf8");
        } catch {
          return { assertion: a, passed: a.kind === "fileLacks", note: `${a.file} does not exist` };
        }
        const hit = new RegExp(a.pattern, a.flags).test(text);
        return { assertion: a, passed: a.kind === "fileContains" ? hit : !hit };
      }
      case "fileUnchanged": {
        if (!ctx.workspace) return { assertion: a, passed: false, note: "no workspace" };
        try {
          const now = lf(fs.readFileSync(path.join(ctx.workspace, a.file), "utf8"));
          const was = lf(task.fixture?.[a.file] ?? "");
          return { assertion: a, passed: now === was, note: now === was ? undefined : `${a.file} was changed` };
        } catch {
          return { assertion: a, passed: false, note: `${a.file} is gone` };
        }
      }
    }
  });
}

export async function runEvalTask(task: EvalTask, opts: EvalRunOptions): Promise<EvalResult> {
  for (const [k, v] of Object.entries(ENV_FOR_EVALS)) {
    if (process.env[k] !== v) throw new Error(`Set ${k}=${v} before running evals (scripts/eval.mts does).`);
  }
  const userId = opts.userId ?? "eval-user";
  const started = Date.now();
  let cassette: Cassette | null = null;
  const host = replayHost(task.id);
  const cassetteFile = path.join(opts.cassetteDir, `${task.id}.jsonl`);

  try {
    if (opts.mode === "replay") {
      if (!fs.existsSync(cassetteFile)) throw new Error(`No cassette for ${task.id} at ${cassetteFile} - run it with --mode record first.`);
      const calls = cassetteFromTrace(cassetteFile);
      cassette = new Cassette(calls);
      registerReplay(host, cassette);
      const first = readTraceFile(cassetteFile).find((e) => e.kind === "model" && e.model);
      const recordedModel = (first?.kind === "model" && first.model) || "replay-model";
      await settingsFor(userId, {
        provider: "custom",
        baseUrl: `https://${host}/v1`,
        apiKeys: "replay-key",
        reasoningModel: recordedModel,
        codingModel: recordedModel,
        utilityModel: recordedModel,
      });
    } else {
      if (!opts.provider) throw new Error("live and record runs need a provider");
      await settingsFor(userId, opts.provider);
    }

    const repoUrl = task.mode === "repo" ? makeFixtureRepo(task, opts.workRoot) : null;
    const project = await prisma.project.create({
      data: {
        name: `eval ${task.id}`,
        userId,
        mode: task.mode,
        repoUrl,
        baseBranch: "main",
        speed: opts.fast ? "fast" : "polished",
        messages: { create: { role: "USER", type: "RESULT", content: task.prompt } },
      },
    });

    let error: string | undefined;
    try {
      await runProjectTask({ projectId: project.id, value: task.prompt });
      if (task.mode === "website") await backgroundSettled(project.id);
    } catch (e) {
      error = (e as Error)?.message ?? String(e);
    }

    const run = await prisma.run.findFirst({ where: { projectId: project.id, kind: task.mode }, orderBy: { startedAt: "desc" } });
    const file = traceFile(project.id, run?.id ?? null);
    const entries = readTraceFile(file);
    const s = summarizeTrace(entries);
    if (opts.mode === "record" && fs.existsSync(file)) {
      fs.mkdirSync(opts.cassetteDir, { recursive: true });
      fs.copyFileSync(file, cassetteFile);
    }

    const last = await prisma.message.findFirst({
      where: { projectId: project.id, role: "ASSISTANT" },
      orderBy: { createdAt: "desc" },
      include: { fragment: true },
    });
    const quality = await prisma.qualityRun.findFirst({ where: { projectId: project.id }, orderBy: { startedAt: "desc" } });
    const row = await prisma.project.findUnique({ where: { id: project.id }, select: { liveFiles: true } });
    const workspace = task.mode === "repo" ? path.join(process.cwd(), ".workspaces", project.id) : null;

    const assertions = checkAssertions(task, {
      files: writtenFiles(row?.liveFiles ?? null, last?.fragment?.files),
      verification: quality?.outcome ?? null,
      workspace: workspace && fs.existsSync(workspace) ? workspace : null,
    });
    const finished = last?.type === "RESULT";
    return {
      taskId: task.id,
      mode: opts.mode,
      passed: finished && assertions.every((a) => a.passed),
      outcome: last?.type ?? null,
      verification: quality?.outcome ?? null,
      assertions,
      metrics: {
        modelCalls: s.modelCalls,
        requests: s.liveRequests,
        tokensIn: s.tokensIn,
        estTokensIn: s.estTokensIn,
        tokensOut: s.tokensOut,
        maxPromptTokens: s.maxPromptTokens,
        toolCalls: s.toolCalls,
        toolErrors: s.toolErrors,
        reminders: s.reminders,
        pruned: s.pruned,
        repairedCalls: s.repairedCalls,
        droppedCalls: s.droppedCalls.length,
        historyTrims: s.historyTrims,
        durationMs: Date.now() - started,
      },
      divergences: cassette?.divergences ?? [],
      ...(error ? { error } : {}),
    };
  } finally {
    if (cassette) unregisterReplay(host);
  }
}

/* -------------------------------------------------------------- reports */

export function resultsTable(results: EvalResult[]): string {
  const rows = results.map((r) => {
    const failed = r.assertions.filter((a) => !a.passed).map((a) => a.assertion.kind + (a.note ? `: ${a.note}` : ""));
    return `| ${r.taskId} | ${r.passed ? "pass" : "FAIL"} | ${r.outcome ?? "-"} | ${r.verification ?? "-"} | ${r.metrics.modelCalls} | ${r.metrics.requests} | ${Math.round((r.metrics.tokensIn + r.metrics.estTokensIn) / 1000)}k | ${r.metrics.toolCalls} | ${r.metrics.reminders} | ${r.divergences.length} | ${(r.metrics.durationMs / 1000).toFixed(0)}s | ${[r.error, ...failed].filter(Boolean).join("; ").replace(/\|/g, "/").slice(0, 160)} |`;
  });
  const passed = results.filter((r) => r.passed).length;
  return [
    `**${passed}/${results.length} passed**`,
    "",
    "| task | result | outcome | verification | model calls | requests | tokens in | tool calls | repeat reminders | divergences | time | notes |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

/** Two result files side by side: which tasks changed, and the totals. */
export function compareResults(before: EvalResult[], after: EvalResult[]): string {
  const ids = [...new Set([...before.map((r) => r.taskId), ...after.map((r) => r.taskId)])];
  const by = (rs: EvalResult[]) => new Map(rs.map((r) => [r.taskId, r]));
  const b = by(before);
  const a = by(after);
  const sum = (rs: EvalResult[], f: (r: EvalResult) => number) => rs.reduce((n, r) => n + f(r), 0);
  const lines = ids.map((id) => {
    const x = b.get(id);
    const y = a.get(id);
    const mark = !x || !y ? "?" : x.passed === y.passed ? "=" : y.passed ? "fixed" : "BROKE";
    return `| ${id} | ${x ? (x.passed ? "pass" : "fail") : "-"} | ${y ? (y.passed ? "pass" : "fail") : "-"} | ${mark} | ${x?.metrics.modelCalls ?? "-"} → ${y?.metrics.modelCalls ?? "-"} |`;
  });
  return [
    `before ${before.filter((r) => r.passed).length}/${before.length}, after ${after.filter((r) => r.passed).length}/${after.length}; ` +
      `model calls ${sum(before, (r) => r.metrics.modelCalls)} → ${sum(after, (r) => r.metrics.modelCalls)}`,
    "",
    "| task | before | after | change | model calls |",
    "|---|---|---|---|---|",
    ...lines,
  ].join("\n");
}
