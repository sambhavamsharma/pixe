import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { tempDir, useTempDatabase } from "@/test/helpers";

/*
 * The harness end to end, through the real entry point (runProjectTask) on a
 * real repository, with only the model replaced by a scripted fake:
 *
 *   - an eval task is recorded, scored on the files and commands in the
 *     workspace, and its trace becomes a cassette;
 *   - the cassette replays the same run with the network switched off, and
 *     scores the same, with zero requests and no divergence;
 *   - the planner asks the user a question: the run stops with a QUESTION
 *     and no commit, and the answer's run skips exploring again;
 *   - a model stuck repeating a call is reminded, and the run leaves a lesson
 *     that the next run's agents are given.
 *
 * Read at module load by the throttle and the sandbox, so set first (T12).
 */
process.env.PROVIDER_MIN_INTERVAL_MS = "0";
process.env.PROVIDER_MAX_RETRIES = "1";
process.env.PIXE_CHECKPOINT_DIR = tempDir("eval-blobs");
process.env.PIXE_TRACE_DIR = tempDir("eval-traces");
process.env.SANDBOX_PROVIDER = "local";
process.env.PIXE_ALLOW_QUESTIONS = "false";
process.env.PIXE_NO_EXTERNAL_SERVICES = "true";
process.env.PIXE_LESSONS = "off";

let prisma: typeof import("@/lib/db").default;
let runner: typeof import("./runner");
let tasks: typeof import("./tasks");
let runProjectTask: typeof import("@/agent").runProjectTask;
let trace: typeof import("@/lib/call-trace");

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("@/lib/db")).default;
  runner = await import("./runner");
  tasks = await import("./tasks");
  ({ runProjectTask } = await import("@/agent"));
  trace = await import("@/lib/call-trace");
}, 180_000);

afterEach(() => vi.unstubAllGlobals());

/* ------------------------------------------------------------- the fake model */

interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: { function: { name: string } }[];
}

const toolCall = (name: string, args: unknown, i = 0) => ({ id: `call_${name}_${Date.now()}_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const reply = (content: string | null, calls: ReturnType<typeof toolCall>[] = []) =>
  new Response(
    JSON.stringify({
      id: "x",
      object: "chat.completion",
      usage: { prompt_tokens: 100, completion_tokens: 20 },
      choices: [{ index: 0, finish_reason: calls.length ? "tool_calls" : "stop", message: { role: "assistant", content, ...(calls.length ? { tool_calls: calls } : {}) } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const MATH = "function add(a, b) {\n  return a + b;\n}\n\nfunction multiply(a, b) {\n  return a * b;\n}\n\nmodule.exports = { add, multiply };\n";
const TEST =
  'const assert = require("node:assert");\nconst { add, multiply } = require("./math.js");\n\nassert.strictEqual(add(2, 3), 5);\nassert.strictEqual(multiply(3, 4), 12);\nconsole.log("ok");\n';

type Script = "normal" | "ask" | "loop";

/** Which agent is asking, from the tools it is offered; what to say, from what it has already done. */
function fakeModel(script: Script, seen: string[]) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/chat/completions")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    const body = JSON.parse(String(init?.body)) as { tools?: { function: { name: string } }[]; messages: ChatMessage[] };
    const offered = (body.tools ?? []).map((t) => t.function.name);
    const called = body.messages.flatMap((m) => (m.role === "assistant" ? (m.tool_calls ?? []).map((c) => c.function.name) : []));
    const system = body.messages.find((m) => m.role === "system")?.content ?? "";

    if (offered.includes("verifyIntegration")) {
      seen.push("integrate");
      return called.includes("verifyIntegration") ? reply("<integration_approved>") : reply(null, [toolCall("verifyIntegration", {})]);
    }
    if (offered.includes("editFile")) {
      seen.push("edit");
      if (script === "loop") {
        // Stuck: the same search, over and over (a cheap call, so the test stays quick).
        const searches = called.filter((c) => c === "searchRepo").length;
        if (searches < 6) return reply(null, [toolCall("searchRepo", { pattern: "multiply", glob: null })]);
      }
      if (!called.includes("writeFile")) return reply(null, [toolCall("writeFile", { path: "math.js", content: MATH }, 0), toolCall("writeFile", { path: "test.js", content: TEST }, 1)]);
      if (!called.includes("runChecks")) return reply(null, [toolCall("runChecks", { command: null })]);
      return reply("<task_summary>Added multiply(a, b) to math.js with a test.</task_summary>");
    }
    if (offered.includes("listFiles")) {
      seen.push("explore");
      return reply("<findings>math.js exports add; test.js checks it; the tests run with node test.js.</findings>");
    }
    if (offered.includes("readFiles")) {
      seen.push("plan");
      if (system.includes("Lessons from earlier runs")) seen.push("plan-saw-lessons");
      const answered = body.messages.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("Keep it in math.js"));
      if (script === "ask" && offered.includes("askUser") && !answered) {
        return reply(null, [toolCall("askUser", { question: "Should multiply live in math.js or a new file?", options: ["Keep it in math.js", "A new file"] })]);
      }
      return reply("<plan>1. Add multiply to math.js and export it. 2. Test it in test.js. 3. Run the checks.</plan>");
    }
    seen.push("text");
    return reply("Added a multiply function.");
  });
}

function useFake(script: Script, seen: string[] = []) {
  const fake = fakeModel(script, seen);
  vi.stubGlobal("fetch", fake);
  // The throttle wraps fetch once per process; re-arm it around this fake.
  globalThis.__pixeThrottleInstalled = false;
  return fake;
}

const FAKE = { provider: "custom", baseUrl: "https://fake-llm.test/v1", apiKeys: "fake-key", reasoningModel: "fake-model", codingModel: "fake-model", utilityModel: "fake-model" };

/* ---------------------------------------------------------------- the tests */

describe("eval: record, then replay with no network", () => {
  const cassetteDir = tempDir("cassettes");
  const workRoot = tempDir("eval-repos");

  it("records a repo task, scored on the workspace itself", async () => {
    const seen: string[] = [];
    useFake("normal", seen);
    const task = tasks.taskById("repo-add-function")!;
    const r = await runner.runEvalTask(task, { mode: "record", provider: FAKE, cassetteDir, workRoot });

    expect(r.error).toBeUndefined();
    expect(r.outcome).toBe("RESULT");
    expect(r.assertions.filter((a) => !a.passed)).toEqual([]);
    expect(r.passed).toBe(true);
    expect(seen.slice(0, 3)).toEqual(["explore", "plan", "edit"]);
    // Two files written in ONE model turn: the pipeline ran both calls.
    expect(r.metrics.requests).toBe(r.metrics.modelCalls);
    expect(r.metrics.toolCalls).toBeGreaterThanOrEqual(4);
    expect(fs.existsSync(path.join(cassetteDir, "repo-add-function.jsonl"))).toBe(true);

    // The trace names the agent behind every model call and every tool call.
    const entries = trace.readTraceFile(path.join(cassetteDir, "repo-add-function.jsonl"));
    const models = entries.filter((e) => e.kind === "model");
    expect(models.map((e) => e.agent)).toEqual(expect.arrayContaining(["explore-agent", "plan-agent", "edit-agent", "integration-agent"]));
    const tools = entries.filter((e) => e.kind === "tool").map((e) => (e as { tool: string }).tool);
    expect(tools).toEqual(expect.arrayContaining(["writeFile", "runChecks", "verifyIntegration"]));
    // No key in the trace, ever.
    expect(fs.readFileSync(path.join(cassetteDir, "repo-add-function.jsonl"), "utf8")).not.toContain("fake-key");
  }, 240_000);

  it("replays it with the network off: same score, zero requests, no divergence", async () => {
    const blocked = vi.fn(async (input: string | URL | Request) => {
      throw new Error(`network used during replay: ${typeof input === "string" ? input : input instanceof URL ? input.href : input.url}`);
    });
    vi.stubGlobal("fetch", blocked);
    globalThis.__pixeThrottleInstalled = false;

    const task = tasks.taskById("repo-add-function")!;
    const r = await runner.runEvalTask(task, { mode: "replay", cassetteDir, workRoot });

    expect(r.error).toBeUndefined();
    expect(r.divergences).toEqual([]);
    expect(r.passed).toBe(true);
    expect(r.metrics.requests).toBe(0);
    expect(r.metrics.modelCalls).toBeGreaterThan(0);
    expect(blocked).not.toHaveBeenCalled();
  }, 240_000);
});

describe("asking the user", () => {
  it("stops at the planner's question with nothing committed, and the answer's run does not explore again", async () => {
    process.env.PIXE_ALLOW_QUESTIONS = "true";
    try {
      const seen: string[] = [];
      useFake("ask", seen);
      const repoUrl = runner.makeFixtureRepo(tasks.taskById("repo-add-function")!, tempDir("ask-repo"));
      await prisma.settings.upsert({ where: { userId: "asker" }, create: { userId: "asker", ...FAKE }, update: FAKE });
      const p = await prisma.project.create({
        data: { name: "ask", userId: "asker", mode: "repo", repoUrl, messages: { create: { role: "USER", type: "RESULT", content: "Add multiply(a, b) and test it." } } },
      });

      await runProjectTask({ projectId: p.id, value: "Add multiply(a, b) and test it." });
      const asked = await prisma.message.findFirst({ where: { projectId: p.id, role: "ASSISTANT" }, orderBy: { createdAt: "desc" }, include: { fragment: true } });
      expect(asked?.type).toBe("QUESTION");
      expect(asked?.content).toBe("Should multiply live in math.js or a new file?\n\nOptions:\n1. Keep it in math.js\n2. A new file");
      expect(asked?.fragment).toBeNull();
      expect(seen).toEqual(["explore", "plan"]);
      const paused = await prisma.project.findUnique({ where: { id: p.id }, select: { pausedState: true } });
      expect(JSON.parse(paused!.pausedState!).findings).toContain("math.js exports add");

      // The answer, as the option button sends it.
      seen.length = 0;
      await prisma.message.create({ data: { projectId: p.id, role: "USER", type: "RESULT", content: "Keep it in math.js" } });
      await runProjectTask({ projectId: p.id, value: "Keep it in math.js" });
      const done = await prisma.message.findFirst({ where: { projectId: p.id, role: "ASSISTANT" }, orderBy: { createdAt: "desc" } });
      expect(done?.type).toBe("RESULT");
      expect(seen[0]).toBe("plan");
      expect(seen).not.toContain("explore");
      expect((await prisma.project.findUnique({ where: { id: p.id }, select: { pausedState: true } }))?.pausedState).toBeNull();
    } finally {
      process.env.PIXE_ALLOW_QUESTIONS = "false";
    }
  }, 300_000);
});

describe("lessons from a run's trace", () => {
  it("reminds a model stuck repeating a call, and gives the next run's agents the lesson", async () => {
    process.env.PIXE_LESSONS = "on";
    try {
      useFake("loop");
      const repoUrl = runner.makeFixtureRepo(tasks.taskById("repo-add-function")!, tempDir("loop-repo"));
      await prisma.settings.upsert({ where: { userId: "looper" }, create: { userId: "looper", ...FAKE }, update: FAKE });
      const p = await prisma.project.create({
        data: { name: "loop", userId: "looper", mode: "repo", repoUrl, messages: { create: { role: "USER", type: "RESULT", content: "Add multiply." } } },
      });
      await runProjectTask({ projectId: p.id, value: "Add multiply." });

      const run = await prisma.run.findFirst({ where: { projectId: p.id }, orderBy: { startedAt: "desc" } });
      const s = trace.summarizeTrace(trace.readTrace(p.id, run!.id));
      expect(s.worstRepeat.searchRepo).toBeGreaterThanOrEqual(5);
      expect(s.reminders).toBeGreaterThanOrEqual(2);

      const lessons = await prisma.lesson.findMany({ where: { userId: "looper" } });
      expect(lessons.map((l) => l.key)).toContain("repeat-loop:searchRepo");
      expect(lessons.every((l) => l.source === "observed" && l.scopeKey === "fake-model")).toBe(true);

      // The next run's planner is told.
      const seen: string[] = [];
      useFake("normal", seen);
      const q = await prisma.project.create({
        data: { name: "next", userId: "looper", mode: "repo", repoUrl, messages: { create: { role: "USER", type: "RESULT", content: "Add multiply." } } },
      });
      await runProjectTask({ projectId: q.id, value: "Add multiply." });
      expect(seen).toContain("plan-saw-lessons");
    } finally {
      process.env.PIXE_LESSONS = "off";
    }
  }, 600_000);
});
