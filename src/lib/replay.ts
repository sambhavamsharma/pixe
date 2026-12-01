import { createHash } from "node:crypto";

import { offeredTools, readTraceFile, type ModelCallEntry } from "./call-trace";

/**
 * Plays recorded model responses back instead of calling a provider.
 *
 * The free tier allows 50 requests a day, and one website build can use most
 * of them - so a harness change could not be checked twice in a day. A trace
 * (src/lib/call-trace.ts) holds every response a run received, in order; a
 * cassette is that list. With one registered, the throttle answers model
 * requests from it and never touches the network, so the same run can be
 * driven through changed harness code as often as needed, for free.
 *
 * Replay matches by who is asking: each recorded call is keyed by the start
 * of its system prompt, and a request gets the earliest unused recording with
 * the same key - so two calls made in parallel (a build's title and reply are
 * generated side by side) cannot swap answers. A request with no matching
 * recording gets the next unused one in order, and that is reported.
 * That is only faithful while the harness asks the same questions, so every
 * request is compared with the one that was recorded, and differences are
 * reported as divergences rather than hidden - the moment a change makes the
 * harness offer different tools, or the recorded answer calls a tool this
 * request does not offer, the result says so. (DeepSeek Harness keeps a
 * separate "refresh" step for the same reason.)
 *
 * Registered by host: the capability and key checks run before any run
 * context exists, so a cassette is keyed by the fake provider's host, and
 * every request to that host is answered - completions from the tape, metadata
 * requests with an empty, successful answer.
 */

export interface CassetteCall {
  /** requestKey() of the recorded request. */
  key: string | null;
  agent: string | null;
  toolsOffered: string[];
  status: number;
  response: string;
}

export interface Divergence {
  index: number;
  kind: "tools-offered" | "tool-not-offered" | "exhausted" | "unmatched";
  detail: string;
}

export class Cassette {
  private index = 0;
  private usedCalls = new Set<number>();
  readonly divergences: Divergence[] = [];

  constructor(private readonly calls: CassetteCall[]) {}

  get used(): number {
    return this.usedCalls.size;
  }

  get length(): number {
    return this.calls.length;
  }

  /** The response for the next model request, or null when the tape has run out. */
  next(requestBody: unknown): { status: number; body: string } | null {
    let parsed: unknown = null;
    try {
      parsed = typeof requestBody === "string" ? JSON.parse(requestBody) : null;
    } catch {
      parsed = null;
    }
    const offered = offeredTools(parsed);
    const key = requestKey(parsed);
    const request = this.index;
    this.index += 1;
    let at = this.calls.findIndex((c, i) => !this.usedCalls.has(i) && key !== null && c.key === key);
    if (at === -1) {
      at = this.calls.findIndex((_, i) => !this.usedCalls.has(i));
      if (at !== -1 && key !== null && this.calls[at].key !== null) {
        this.divergences.push({ index: request, kind: "unmatched", detail: `no recorded call for this agent's prompt; took recording ${at + 1}` });
      }
    }
    if (at === -1) {
      this.divergences.push({
        index: request,
        kind: "exhausted",
        detail: `the run asked for a response number ${request + 1}; ${this.calls.length} were recorded`,
      });
      return null;
    }
    this.usedCalls.add(at);
    const call = this.calls[at];

    const was = [...call.toolsOffered].sort().join(",");
    const now = [...offered].sort().join(",");
    if (was !== now) {
      this.divergences.push({
        index: at,
        kind: "tools-offered",
        detail: `recorded for [${was}], now offering [${now}]`,
      });
    }
    for (const name of toolCallNames(call.response)) {
      if (!offered.includes(name)) {
        this.divergences.push({ index: at, kind: "tool-not-offered", detail: `recorded answer calls ${name}` });
      }
    }
    return { status: call.status, body: call.response };
  }
}

function toolCallNames(body: string): string[] {
  try {
    const parsed = JSON.parse(body) as { choices?: { message?: { tool_calls?: { function?: { name?: string } }[] } }[] };
    return (parsed.choices?.[0]?.message?.tool_calls ?? []).map((c) => c.function?.name ?? "").filter(Boolean);
  } catch {
    return [];
  }
}

/** The model calls of a recorded trace, as a cassette. Failed calls are kept: replaying a run means replaying its failures too. */
export function cassetteFromTrace(file: string): CassetteCall[] {
  return readTraceFile(file)
    .filter((e): e is ModelCallEntry => e.kind === "model" && typeof e.response === "string")
    .map((e) => {
      let parsed: unknown = null;
      try {
        parsed = e.request ? JSON.parse(e.request) : null;
      } catch {
        parsed = null;
      }
      return { key: requestKey(parsed), agent: e.agent, toolsOffered: e.toolsOffered, status: e.status ?? 200, response: e.response! };
    });
}

/**
 * Who is asking, from the request alone: the first 300 characters of the
 * system prompt (OpenAI's first system message, Anthropic's `system`). Long
 * enough to tell every agent apart, short enough that the parts that vary
 * from run to run - the plan, the design brief, lessons - come later.
 */
export function requestKey(request: unknown): string | null {
  const r = request as { messages?: { role?: string; content?: unknown }[]; system?: unknown } | null;
  if (!r) return null;
  const sys = r.messages?.find((m) => m.role === "system")?.content ?? r.system;
  const text = typeof sys === "string" ? sys : Array.isArray(sys) ? sys.map((p) => (p as { text?: string })?.text ?? "").join("") : "";
  if (!text) return null;
  return createHash("sha1").update(text.slice(0, 300)).digest("hex").slice(0, 16);
}

/* ------------------------------------------------------------- registry */

const registry = globalThis as unknown as { __pixeReplay?: Map<string, Cassette> };
registry.__pixeReplay ??= new Map();

export function registerReplay(host: string, cassette: Cassette): void {
  registry.__pixeReplay!.set(host.toLowerCase(), cassette);
}

export function unregisterReplay(host: string): void {
  registry.__pixeReplay!.delete(host.toLowerCase());
}

export function replayFor(url: string): Cassette | null {
  try {
    return registry.__pixeReplay!.get(new URL(url).host.toLowerCase()) ?? null;
  } catch {
    return null;
  }
}
