import fs from "node:fs";
import path from "node:path";

/**
 * A per-run record of every model call and every tool call.
 *
 * Before this, a build that died at "turn 9 of 40" left the activity feed and a
 * request count, and nothing that said which agent was asking, how big its
 * prompt had grown, what the model answered or which tool it called. The
 * throttle already sees every provider request, and the tool pipeline sees
 * every tool call, so both append one JSON line here.
 *
 * One file per run, `<PIXE_TRACE_DIR>/<projectId>/<runId>.jsonl`, in append
 * order - the shape DeepSeek Harness uses for its session log. The model lines
 * keep the full request and response bodies, which is what makes a trace
 * replayable (src/lib/replay.ts): the eval runner turns a recorded trace into a
 * cassette and plays the responses back with no provider at all.
 *
 * Never holds a key: the request body has none (it travels in a header, which
 * is not recorded) and the URL is reduced to host and path.
 */

export const traceRoot = (): string => path.resolve(process.env.PIXE_TRACE_DIR ?? ".traces");

/** Old runs kept per project; the oldest go first. A trace can run to a few MB. */
const KEEP_RUNS = Number(process.env.PIXE_TRACE_KEEP ?? 25);

const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80);

export interface ModelCallEntry {
  kind: "model";
  seq: number;
  at: string;
  projectId: string | null;
  runId: string | null;
  agent: string | null;
  /** host + path only. */
  endpoint: string;
  model: string | null;
  messages: number;
  requestChars: number;
  /** chars / 4: a rough figure, comparable from run to run. */
  estTokens: number;
  toolsOffered: string[];
  maxTokens: number | null;
  status: number | null;
  ok: boolean;
  latencyMs: number;
  /** Requests actually sent for this one call, retries included. */
  attempts: number;
  usage: { prompt: number | null; completion: number | null } | null;
  toolCalls: string[];
  finishReason: string | null;
  /** Tool calls the throttle repaired or dropped (malformed JSON, unknown tool). */
  repaired: number;
  dropped: { tool: string; reason: string }[];
  error: string | null;
  replayed: boolean;
  request?: string;
  response?: string;
}

export interface ToolCallEntry {
  kind: "tool";
  seq: number;
  at: string;
  projectId: string | null;
  runId: string | null;
  agent: string | null;
  tool: string;
  /** The canonical arguments, cut to 300 characters. */
  args: string;
  latencyMs: number;
  resultChars: number;
  ok: boolean;
  /** Result was too long and was cut to its head and tail (the rest kept for paging). */
  pruned: boolean;
  /** The same call with the same arguments, this many times in a row. */
  repeat: number;
  reminder: boolean;
  error: string | null;
  /** Files the tool confirmed it wrote, without file contents. */
  filesWritten?: string[];
}

export interface NoteEntry {
  kind: "note";
  seq: number;
  at: string;
  projectId: string | null;
  runId: string | null;
  agent: string | null;
  label: string;
  detail?: string;
}

export type TraceEntry = ModelCallEntry | ToolCallEntry | NoteEntry;

/** An entry as a caller writes it: the bookkeeping fields are filled in here. */
export type TraceInput = TraceEntry extends infer E
  ? E extends TraceEntry
    ? Omit<E, "seq" | "at" | "projectId" | "runId">
    : never
  : never;

/* ---------------------------------------------------------------- writing */

const seqStore = globalThis as unknown as { __pixeTraceSeq?: Map<string, number> };
seqStore.__pixeTraceSeq ??= new Map();

export function traceFile(projectId: string, runId: string | null): string {
  return path.join(traceRoot(), safe(projectId), `${safe(runId ?? "adhoc")}.jsonl`);
}

function prune(dir: string): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(KEEP_RUNS)) fs.rmSync(path.join(dir, f), { force: true });
  } catch {
    // Retention is housekeeping; never worth an error.
  }
}

/**
 * Append one entry. Synchronous on purpose: the entries of one run must land in
 * the order they happened, and this is one small write per model or tool call.
 * Best effort - a trace is never worth failing a build over.
 */
export function appendTrace(
  projectId: string | null | undefined,
  runId: string | null | undefined,
  entry: TraceInput,
): void {
  if (!projectId || process.env.PIXE_TRACE === "off") return;
  try {
    const file = traceFile(projectId, runId ?? null);
    const fresh = !fs.existsSync(file);
    if (fresh) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      prune(path.dirname(file));
    }
    const key = file;
    const seq = (seqStore.__pixeTraceSeq!.get(key) ?? (fresh ? 0 : countLines(file))) + 1;
    seqStore.__pixeTraceSeq!.set(key, seq);
    const line = { ...entry, seq, at: new Date().toISOString(), projectId, runId: runId ?? null };
    fs.appendFileSync(file, JSON.stringify(line) + "\n");
  } catch (e) {
    console.warn("[trace] write failed:", (e as Error)?.message);
  }
}

function countLines(file: string): number {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

/* ---------------------------------------------------- which agent is asking */

/*
 * agent-kit builds the request itself and says nothing about which agent it is
 * for, so the harness notes the agent at the start of each of its turns
 * (src/agent/harness.ts) and the throttle reads it back. One run per project at
 * a time, so the project id is enough of a key.
 */
const agentStore = globalThis as unknown as { __pixeTraceAgent?: Map<string, string> };
agentStore.__pixeTraceAgent ??= new Map();

export function noteAgent(projectId: string, agent: string | null): void {
  if (agent) agentStore.__pixeTraceAgent!.set(projectId, agent);
  else agentStore.__pixeTraceAgent!.delete(projectId);
}

export function agentFor(projectId: string | null | undefined): string | null {
  return projectId ? (agentStore.__pixeTraceAgent!.get(projectId) ?? null) : null;
}

/* ---------------------------------------------------------------- reading */

export function readTraceFile(file: string): TraceEntry[] {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as TraceEntry);
  } catch {
    return [];
  }
}

export function readTrace(projectId: string, runId: string | null): TraceEntry[] {
  return readTraceFile(traceFile(projectId, runId));
}

/** The runs a project has traces for, newest first. */
export function listTraces(projectId: string): { runId: string; file: string; bytes: number; modified: Date }[] {
  const dir = path.join(traceRoot(), safe(projectId));
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { runId: f.replace(/\.jsonl$/, ""), file: path.join(dir, f), bytes: st.size, modified: st.mtime };
      })
      .sort((a, b) => b.modified.getTime() - a.modified.getTime());
  } catch {
    return [];
  }
}

export interface TraceSummary {
  modelCalls: number;
  /** Requests that reached a provider (replayed and failed calls excluded). */
  liveRequests: number;
  attempts: number;
  tokensIn: number;
  tokensOut: number;
  /** Sum of estTokens where the provider reported no usage. */
  estTokensIn: number;
  maxPromptTokens: number;
  modelMs: number;
  toolCalls: number;
  toolMs: number;
  toolErrors: number;
  pruned: number;
  reminders: number;
  /** Longest run of identical calls, by tool. */
  worstRepeat: Record<string, number>;
  repairedCalls: number;
  droppedCalls: { tool: string; reason: string }[];
  unknownTools: string[];
  errors: string[];
  /** Turns whose history had to be cut to fit the context window. */
  historyTrims: number;
  byAgent: Record<string, { calls: number; tokensIn: number; tools: number }>;
}

export function summarizeTrace(entries: TraceEntry[]): TraceSummary {
  const s: TraceSummary = {
    modelCalls: 0,
    liveRequests: 0,
    attempts: 0,
    tokensIn: 0,
    tokensOut: 0,
    estTokensIn: 0,
    maxPromptTokens: 0,
    modelMs: 0,
    toolCalls: 0,
    toolMs: 0,
    toolErrors: 0,
    pruned: 0,
    reminders: 0,
    worstRepeat: {},
    repairedCalls: 0,
    droppedCalls: [],
    unknownTools: [],
    errors: [],
    historyTrims: 0,
    byAgent: {},
  };
  const agent = (name: string | null) => (s.byAgent[name ?? "?"] ??= { calls: 0, tokensIn: 0, tools: 0 });
  for (const e of entries) {
    if (e.kind === "model") {
      s.modelCalls += 1;
      if (!e.replayed) s.liveRequests += e.attempts;
      s.attempts += e.attempts;
      const prompt = e.usage?.prompt ?? null;
      if (prompt != null) s.tokensIn += prompt;
      else s.estTokensIn += e.estTokens;
      s.tokensOut += e.usage?.completion ?? 0;
      s.maxPromptTokens = Math.max(s.maxPromptTokens, prompt ?? e.estTokens);
      s.modelMs += e.latencyMs;
      s.repairedCalls += e.repaired;
      for (const d of e.dropped) {
        s.droppedCalls.push(d);
        if (/not available/.test(d.reason) && !s.unknownTools.includes(d.tool)) s.unknownTools.push(d.tool);
      }
      if (e.error) s.errors.push(e.error);
      const a = agent(e.agent);
      a.calls += 1;
      a.tokensIn += prompt ?? e.estTokens;
    } else if (e.kind === "tool") {
      s.toolCalls += 1;
      s.toolMs += e.latencyMs;
      if (!e.ok) s.toolErrors += 1;
      if (e.pruned) s.pruned += 1;
      if (e.reminder) s.reminders += 1;
      s.worstRepeat[e.tool] = Math.max(s.worstRepeat[e.tool] ?? 0, e.repeat);
      agent(e.agent).tools += 1;
    } else if (e.kind === "note" && e.label.startsWith("history fitted")) {
      s.historyTrims += 1;
    }
  }
  return s;
}

/* ----------------------------------------------- summarising a model call */

interface ChatRequest {
  model?: string;
  messages?: unknown[];
  tools?: { function?: { name?: string }; name?: string }[];
  max_tokens?: number;
  max_completion_tokens?: number;
}

export function describeRequest(body: unknown): {
  model: string | null;
  messages: number;
  requestChars: number;
  estTokens: number;
  toolsOffered: string[];
  maxTokens: number | null;
} {
  const text = typeof body === "string" ? body : "";
  let parsed: ChatRequest = {};
  try {
    parsed = JSON.parse(text) as ChatRequest;
  } catch {
    // Not JSON - recorded by size only.
  }
  return {
    model: parsed.model ?? null,
    messages: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
    requestChars: text.length,
    estTokens: Math.round(text.length / 4),
    toolsOffered: offeredTools(parsed),
    maxTokens: parsed.max_tokens ?? parsed.max_completion_tokens ?? null,
  };
}

/** Tool names a request offers: OpenAI's `function.name`, Anthropic's and Ollama's `name`. */
export function offeredTools(request: unknown): string[] {
  const tools = (request as ChatRequest | null)?.tools;
  if (!Array.isArray(tools)) return [];
  return tools.map((t) => t?.function?.name ?? t?.name ?? "").filter(Boolean);
}

export function describeResponse(body: string): {
  usage: ModelCallEntry["usage"];
  toolCalls: string[];
  finishReason: string | null;
} {
  try {
    const parsed = JSON.parse(body) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
      prompt_eval_count?: number;
      eval_count?: number;
      choices?: { finish_reason?: string; message?: { tool_calls?: { function?: { name?: string } }[] } }[];
      content?: { type?: string; name?: string }[];
      stop_reason?: string;
      message?: { tool_calls?: { function?: { name?: string } }[] };
      done_reason?: string;
    };
    const u = parsed.usage;
    const usage =
      u || parsed.prompt_eval_count != null
        ? {
            prompt: u?.prompt_tokens ?? u?.input_tokens ?? parsed.prompt_eval_count ?? null,
            completion: u?.completion_tokens ?? u?.output_tokens ?? parsed.eval_count ?? null,
          }
        : null;
    const choice = parsed.choices?.[0];
    const toolCalls = [
      ...(choice?.message?.tool_calls ?? []).map((c) => c.function?.name ?? "?"),
      ...(parsed.content ?? []).filter((c) => c.type === "tool_use").map((c) => c.name ?? "?"),
      ...(parsed.message?.tool_calls ?? []).map((c) => c.function?.name ?? "?"),
    ];
    return { usage, toolCalls, finishReason: choice?.finish_reason ?? parsed.stop_reason ?? parsed.done_reason ?? null };
  } catch {
    return { usage: null, toolCalls: [], finishReason: null };
  }
}

/** host + path, never the query string (some providers take keys there). */
export function endpointOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url.split("?")[0];
  }
}
