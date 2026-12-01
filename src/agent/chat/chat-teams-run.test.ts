import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { tempDir, useTempDatabase } from "@/test/helpers";

/*
 * Chat's three teams end to end, through the real entry point
 * (runProjectTask): the harness, the throttle, agent-kit, the sandbox, the
 * claim check, the re-run check. Only the model is a script, and the web is
 * a fake Wikipedia - the research team must not need the internet to test.
 */
process.env.PROVIDER_MIN_INTERVAL_MS = "0";
process.env.PROVIDER_MAX_RETRIES = "1";
process.env.PIXE_TRACE_DIR = tempDir("chat-run-traces");
process.env.PIXE_CHAT_DATA_DIR = tempDir("chat-run-data");
process.env.PIXE_LESSONS = "off";

const web = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/web-read", () => ({
  WebReadError: class extends Error {},
  readPublicPage: async () => {
    throw new Error("no pages in this test");
  },
  fetchPublicText: async (url: string) => {
    web.calls.push(url);
    if (url.includes("list=search")) {
      return { url: new URL(url), type: "application/json", body: JSON.stringify({ query: { search: [{ title: "Lisbon" }] } }) };
    }
    if (url.includes("prop=extracts")) {
      const extract =
        "Lisbon is the capital and largest city of Portugal, with a population of 545,000 within its city limits. " +
        "Lisbon lies on the north bank of the Tagus estuary.\n\nThe 1755 Lisbon earthquake destroyed much of the city.";
      return { url: new URL(url), type: "application/json", body: JSON.stringify({ query: { pages: { "1": { title: "Lisbon", extract } } } }) };
    }
    return { url: new URL(url), type: "application/atom+xml", body: "<feed></feed>" };
  },
  extractText: (s: string) => ({ title: null, text: s }),
}));

let prisma: typeof import("@/lib/db").default;
let runProjectTask: typeof import("@/agent").runProjectTask;
let storeDataFile: typeof import("@/lib/data-files").storeDataFile;
let chunkText: typeof import("@/lib/documents").chunkText;
let trace: typeof import("@/lib/call-trace");
let team: { build: typeof import("@/lib/team-status").buildTeamStatus; roster: typeof import("@/lib/team-roster").rosterFor };

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("@/lib/db")).default;
  ({ runProjectTask } = await import("@/agent"));
  ({ storeDataFile } = await import("@/lib/data-files"));
  ({ chunkText } = await import("@/lib/documents"));
  trace = await import("@/lib/call-trace");
  team = { build: (await import("@/lib/team-status")).buildTeamStatus, roster: (await import("@/lib/team-roster")).rosterFor };
}, 180_000);

afterEach(() => vi.unstubAllGlobals());

/* ------------------------------------------------------------ the model */

interface Msg {
  role: string;
  content?: string | null;
  tool_calls?: { function: { name: string } }[];
}

const call = (name: string, args: unknown) => ({ id: `c_${name}_${Math.random().toString(36).slice(2, 7)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const reply = (content: string | null, calls: ReturnType<typeof call>[] = []) =>
  new Response(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: calls.length ? "tool_calls" : "stop", message: { role: "assistant", content, ...(calls.length ? { tool_calls: calls } : {}) } }],
      usage: { prompt_tokens: 50, completion_tokens: 10 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const SCRIPT = `const d = require("./pixe-data.cjs");
const rows = d.load("sales.csv");
const total = d.sum(d.pluck(rows, "amount"));
const by = d.aggregate(rows, "region", (rs) => d.sum(d.pluck(rs, "amount")));
d.chart({ type: "bar", title: "Sales by region", labels: Object.keys(by), values: Object.values(by) });
d.result({ total, orders: rows.length, top_region: "South" });`;

function fakeModel(seen: string[]) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/chat/completions")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    const body = JSON.parse(String(init?.body)) as { messages: Msg[] };
    const system = body.messages.find((m) => m.role === "system")?.content ?? "";
    const results = body.messages.filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
    const lastResult = results.at(-1) ?? "";

    if (system.includes("You are a data analyst")) {
      seen.push("data-analyst");
      const called = body.messages.flatMap((m) => (m.tool_calls ?? []).map((c) => c.function.name));
      if (!called.includes("describeData")) return reply(null, [call("describeData", {})]);
      if (!called.includes("runCode")) return reply(null, [call("runCode", { code: 'const d=require("./pixe-data.cjs"); console.log(d.load("sales.csv").length)' })]);
      if (!called.includes("finishAnalysis")) {
        // First try writes a figure by hand: the re-run check must refuse it.
        return reply(null, [call("finishAnalysis", { script: SCRIPT, report: "Total sales were 400 over {{orders}} orders." })]);
      }
      if (lastResult.includes("Not accepted")) {
        return reply(null, [call("finishAnalysis", { script: SCRIPT, report: "Total sales were {{total}} over {{orders}} orders; {{top_region}} sold the most." })]);
      }
      return reply("<analysis_done>");
    }
    if (system.includes("You plan web research")) {
      seen.push("query-planner");
      return reply("Lisbon capital Portugal\nLisbon population");
    }
    if (system.includes("You write a short research answer")) {
      seen.push("research-writer");
      return reply("Lisbon is the capital of Portugal [S1]. Lisbon has 3 million residents [S1].");
    }
    if (system.includes("Some sentences in the draft")) {
      seen.push("fact-reviser");
      return reply("Lisbon is the capital of Portugal [S1]. Lisbon has a population of 545,000 within its city limits [S1].");
    }
    if (system.includes("You plan a document")) {
      seen.push("outline-agent");
      return reply("# Refund policy brief\n## Who can get a refund\nEligibility.\n## How long it takes\nTimelines.");
    }
    if (system.includes("You write the document")) {
      seen.push("doc-writer");
      return reply("# Refund policy brief\n## Who can get a refund\nCustomers can request a refund within 30 days of purchase [D1].\n## How long it takes\nRefunds are processed within 5 business days [D1].");
    }
    seen.push("other");
    return reply("ok");
  });
}

function useFake(seen: string[]) {
  vi.stubGlobal("fetch", fakeModel(seen));
  globalThis.__pixeThrottleInstalled = false;
}

async function chatProject(userId: string, value: string) {
  const s = { provider: "custom", baseUrl: "https://fake-llm.test/v1", apiKeys: "k", reasoningModel: "fake-model", codingModel: "fake-model", utilityModel: "fake-model" };
  await prisma.settings.upsert({ where: { userId }, create: { userId, ...s }, update: s });
  return prisma.project.create({ data: { name: "chat", userId, mode: "chat", messages: { create: { role: "USER", type: "RESULT", content: value } } } });
}

const lastReply = (projectId: string) =>
  prisma.message.findFirst({ where: { projectId, role: "ASSISTANT" }, orderBy: { createdAt: "desc" } });

describe("chat teams", () => {
  it("data: analyses an upload in the sandbox, refuses a hand-written figure, and replies with checked numbers and a chart", async () => {
    const seen: string[] = [];
    useFake(seen);
    const p = await chatProject("data-user", "What were total sales?");
    await storeDataFile(p.id, "sales.csv", new TextEncoder().encode("region,amount\nNorth,100\nSouth,250\nNorth,50\n"));

    await runProjectTask({ projectId: p.id, value: "What were total sales?", intent: "data" });
    const r = await lastReply(p.id);
    expect(r?.type).toBe("RESULT");
    expect(r?.content).toMatch(/^Total sales were 400 over 3 orders; South sold the most\./);
    const chart = /\[\[chart:([^\]]+)\]\]/.exec(r!.content)![1];
    expect(fs.readFileSync(path.join(process.env.PIXE_CHAT_DATA_DIR!, p.id, "runs", chart), "utf8")).toContain("Sales by region");
    expect(r?.content).toMatch(/all 3 figures above come from that run/);

    // The re-run check refused the first report, then passed the second.
    const run = await prisma.run.findFirst({ where: { projectId: p.id } });
    const entries = trace.readTrace(p.id, run!.id);
    const gates = entries.filter((e) => e.kind === "note" && e.label.startsWith("gate:")).map((e) => (e as { label: string }).label);
    expect(gates).toEqual(["gate: router chose data", "gate: re-run check failed", "gate: re-run check passed"]);

    // And the Team view reads that run as the data team's.
    const status = team.build(team.roster("chat"), entries, { running: false, outcome: "RESULT" });
    expect(status.branchUsed).toBe("data");
    expect(status.members["data-analyst"].calls).toBeGreaterThanOrEqual(5);
    expect(status.members["rerun-check"].state).toBe("passed");
  }, 120_000);

  it("research: searches, writes with citations, revises the unsupported sentence, and lists its sources", async () => {
    const seen: string[] = [];
    useFake(seen);
    const p = await chatProject("research-user", "Research Lisbon's size");
    await runProjectTask({ projectId: p.id, value: "Research Lisbon's size" });

    expect(seen).toEqual(["query-planner", "research-writer", "fact-reviser"]);
    expect(web.calls.some((u) => u.includes("en.wikipedia.org"))).toBe(true);
    const r = await lastReply(p.id);
    expect(r?.content).toMatch(/^Lisbon is the capital of Portugal \[S1\]\. Lisbon has a population of 545,000 within its city limits \[S1\]\./);
    expect(r?.content).toContain("Sources:\n[S1] Lisbon (Wikipedia) - https://en.wikipedia.org/wiki/Lisbon");
    expect(r?.content).toMatch(/Checked: 2 of 2 cited sentences were found in the source they cite after one revision\./);
    expect(r?.content).not.toContain("3 million");
  }, 120_000);

  it("docs: outlines, writes from the uploads with references, and saves the document", async () => {
    const seen: string[] = [];
    useFake(seen);
    const p = await chatProject("docs-user", "Write a brief on our refund policy");
    const text = "Refund policy. Customers can request a refund within 30 days of purchase. Refunds are processed within 5 business days.";
    await prisma.document.create({ data: { projectId: p.id, name: "policy.txt", kind: "text", chars: text.length, text, chunks: JSON.stringify(chunkText(text)) } });

    await runProjectTask({ projectId: p.id, value: "Write a brief on our refund policy" });
    expect(seen).toEqual(["outline-agent", "doc-writer"]);
    const r = await lastReply(p.id);
    expect(r?.content).toMatch(/^# Refund policy brief/);
    expect(r?.content).toContain("References:\n[D1] policy.txt");
    expect(r?.content).toMatch(/Checked: 2 of 2 cited sentences were found in the source they cite\./);
    const file = /\[\[file:([^\]]+)\]\]/.exec(r!.content)![1];
    expect(fs.readFileSync(path.join(process.env.PIXE_CHAT_DATA_DIR!, p.id, "runs", file), "utf8")).toContain("## References");
  }, 120_000);

  it("an ordinary message is still one quick answer", async () => {
    const seen: string[] = [];
    useFake(seen);
    const p = await chatProject("plain-user", "hello there");
    await runProjectTask({ projectId: p.id, value: "hello there" });
    expect(seen).toEqual(["other"]);
    expect((await lastReply(p.id))?.content).toBe("ok");
  }, 60_000);
});
