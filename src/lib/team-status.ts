import type { ModelCallEntry, ToolCallEntry, TraceEntry } from "./call-trace";
import { allMembers, NETWORK_ALIASES, type TeamRoster } from "./team-roster";

/**
 * A run's trace, read as the work of a team: who worked, in what order, what
 * each member cost, what each check decided, and where the time went.
 *
 * Pure: the Team view's procedure gathers the trace and a few facts from the
 * database and calls this. Nothing here is estimated that the trace does not
 * record - a member that left no trace line is "idle", not guessed at.
 */

export type MemberState = "working" | "done" | "failed" | "idle" | "passed" | "warning" | "incomplete";

export interface MemberStatus {
  id: string;
  state: MemberState;
  calls: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  modelMs: number;
  toolMs: number;
  tools: { name: string; count: number; errors: number }[];
  reminders: number;
  historyTrims: number;
  errors: string[];
  /** The member's last reply, or for a check its last verdict. */
  last: string | null;
  lastAt: string | null;
  model: string | null;
  filesWritten: string[];
  recentTools: { tool: string; args: string; ok: boolean; resultChars: number; at: string; filesWritten?: string[] }[];
  gateNotes: { label: string; detail: string; at: string }[];
}

export interface TimelineSegment {
  id: string;
  start: number;
  end: number;
  calls: number;
}

export interface TeamStatus {
  branchUsed: string | null;
  active: string | null;
  members: Record<string, MemberStatus>;
  timeline: TimelineSegment[];
  totals: { calls: number; requests: number; tokens: number; modelMs: number; wallMs: number };
  insights: string[];
  events: { id: string; at: string; label: string; kind: "agent" | "tool" | "decision"; filesWritten?: string[]; failed?: boolean }[];
}

export interface TeamFacts {
  running: boolean;
  /** Website: the full verification attached to this run. */
  verification?: string | null;
  verificationRunning?: boolean;
  /** Repo: whether the delivered branch's checks passed. */
  checksPassed?: boolean | null;
}

const idOf = (agent: string | null) => (agent ? (NETWORK_ALIASES[agent] ?? agent) : "?");

function lastReply(e: ModelCallEntry): string | null {
  if (!e.response) return null;
  try {
    const parsed = JSON.parse(e.response) as { choices?: { message?: { content?: unknown } }[] };
    const msg = parsed.choices?.[0]?.message;
    const text = typeof msg?.content === "string" ? msg.content.trim() : "";
    if (text) return text.replace(/<\/?(?:task_summary|phase_report|plan_summary|final_answer)>/gi, "").trim().slice(0, 2400);
    return null;
  } catch {
    return null;
  }
}

const blank = (id: string): MemberStatus => ({
  id,
  state: "idle",
  calls: 0,
  requests: 0,
  tokensIn: 0,
  tokensOut: 0,
  modelMs: 0,
  toolMs: 0,
  tools: [],
  reminders: 0,
  historyTrims: 0,
  errors: [],
  last: null,
  lastAt: null,
  model: null,
  filesWritten: [],
  recentTools: [],
  gateNotes: [],
});

export function buildTeamStatus(roster: TeamRoster, entries: TraceEntry[], facts: TeamFacts): TeamStatus {
  const members: Record<string, MemberStatus> = {};
  for (const m of allMembers(roster)) members[m.id] = blank(m.id);
  const get = (id: string) => (members[id] ??= blank(id));

  const toolCounts = new Map<string, Map<string, { count: number; errors: number }>>();
  let branchUsed: string | null = null;
  let lastActor: string | null = null;
  const timeline: TimelineSegment[] = [];
  const events: TeamStatus["events"] = [];

  for (const e of entries) {
    const t = Date.parse(e.at);
    if (e.kind === "model") {
      const m = get(idOf(e.agent));
      m.calls += 1;
      if (!e.replayed) m.requests += e.attempts;
      m.tokensIn += e.usage?.prompt ?? e.estTokens;
      m.tokensOut += e.usage?.completion ?? 0;
      m.modelMs += e.latencyMs;
      m.model = e.model ?? m.model;
      if (!e.ok && e.error) m.errors.push(e.error.slice(0, 200));
      m.last = lastReply(e) ?? m.last;
      m.lastAt = e.at;
      m.state = e.ok ? "done" : "failed";
      lastActor = m.id;
      const start = t - e.latencyMs;
      const prev = timeline.at(-1);
      if (prev && prev.id === m.id) {
        prev.end = t;
        prev.calls += 1;
      } else timeline.push({ id: m.id, start, end: t, calls: 1 });
      if (!e.ok || !e.toolCalls.length) events.push({ id: m.id, at: e.at, label: e.ok ? "Model reply recorded" : "Model call failed", kind: "agent", failed: !e.ok });
    } else if (e.kind === "tool") {
      const m = get(idOf(e.agent));
      m.toolMs += e.latencyMs;
      if (e.reminder) m.reminders += 1;
      const per = toolCounts.get(m.id) ?? new Map();
      const c = per.get(e.tool) ?? { count: 0, errors: 0 };
      c.count += 1;
      if (!e.ok) c.errors += 1;
      per.set(e.tool, c);
      toolCounts.set(m.id, per);
      m.recentTools.push({ tool: e.tool, args: (e as ToolCallEntry).args.slice(0, 160), ok: e.ok, resultChars: e.resultChars, at: e.at, filesWritten: e.filesWritten });
      if (e.filesWritten?.length) m.filesWritten = [...new Set([...m.filesWritten, ...e.filesWritten])].slice(0, 60);
      if (m.recentTools.length > 8) m.recentTools.shift();
      m.lastAt = e.at;
      if (m.calls === 0) m.state = e.ok ? "done" : "failed";
      lastActor = m.id;
      events.push({ id: m.id, at: e.at, label: e.tool, kind: "tool", filesWritten: e.filesWritten, failed: !e.ok });
    } else if (e.kind === "note") {
      if (e.label === "agent: turn started") {
        const m = get(idOf(e.agent));
        lastActor = m.id;
        m.lastAt = e.at;
        continue;
      }
      if (e.label.startsWith("history fitted")) {
        get(idOf(e.agent)).historyTrims += 1;
        continue;
      }
      if (!e.label.startsWith("gate:")) continue;
      const m = get(idOf(e.agent));
      const label = e.label.slice(5).trim();
      m.gateNotes.push({ label, detail: e.detail ?? "", at: e.at });
      m.last = `${label}${e.detail ? ` - ${e.detail}` : ""}`;
      m.lastAt = e.at;
      m.state = /fail|nothing/.test(label) ? "failed" : "passed";
      lastActor = m.id;
      events.push({ id: m.id, at: e.at, label, kind: "decision", failed: m.state === "failed" });
      const chose = /^router chose (\w+)/.exec(label);
      if (chose) branchUsed = chose[1];
    }
  }

  for (const [id, per] of toolCounts) {
    get(id).tools = [...per.entries()].map(([name, v]) => ({ name, ...v })).sort((x, y) => y.count - x.count);
  }

  // Checks recorded elsewhere than the trace.
  if (roster.mode === "website") {
    const v = facts.verification;
    if (v) get("full-checks").state = v === "verified" ? "passed" : v === "verified_with_warnings" ? "warning" : v === "incomplete" ? "incomplete" : "failed";
  }
  if (roster.mode === "repo" && facts.checksPassed != null) {
    get("integration-gate").state = facts.checksPassed ? "passed" : "failed";
    get("integration-gate").last = facts.checksPassed ? "The branch merges and its checks pass" : "Delivered with failing checks";
  }
  if (roster.mode !== "chat") branchUsed = roster.branches[0]?.id ?? null;

  const active = facts.running ? (facts.verificationRunning ? "full-checks" : lastActor) : null;
  if (active) get(active).state = "working";

  const all = Object.values(members);
  const totals = {
    calls: all.reduce((n, m) => n + m.calls, 0),
    requests: all.reduce((n, m) => n + m.requests, 0),
    tokens: all.reduce((n, m) => n + m.tokensIn + m.tokensOut, 0),
    modelMs: all.reduce((n, m) => n + m.modelMs, 0),
    wallMs: timeline.length ? timeline.at(-1)!.end - timeline[0].start : 0,
  };

  return { branchUsed, active, members, timeline, totals, insights: insights(all, totals), events: events.slice(-60).reverse() };
}

function insights(all: MemberStatus[], totals: TeamStatus["totals"]): string[] {
  const out: string[] = [];
  const working = all.filter((m) => m.calls > 0);
  if (working.length > 1 && totals.modelMs > 0) {
    const slow = [...working].sort((a, b) => b.modelMs - a.modelMs)[0];
    const share = Math.round((slow.modelMs / totals.modelMs) * 100);
    if (share >= 40) out.push(`${slow.id} took ${share}% of the model time.`);
    const busy = [...working].sort((a, b) => b.requests - a.requests)[0];
    if (busy.requests >= 3 && busy.id !== slow.id) out.push(`${busy.id} made the most requests (${busy.requests}).`);
  }
  for (const m of all) {
    if (m.reminders) out.push(`${m.id} repeated the same tool call and was reminded ${m.reminders} time${m.reminders === 1 ? "" : "s"}.`);
    if (m.historyTrims >= 2) out.push(`${m.id}'s history was cut to fit the context window on ${m.historyTrims} turns.`);
    const failedTools = m.tools.filter((t) => t.errors >= 2);
    for (const t of failedTools) out.push(`${m.id}: ${t.name} failed ${t.errors} of ${t.count} times.`);
    if (m.state === "failed" && m.gateNotes.length) out.push(`${m.id}: ${m.last}`);
    if (m.errors.length) out.push(`${m.id} hit a provider error: ${m.errors.at(-1)}`);
  }
  return out.slice(0, 8);
}
