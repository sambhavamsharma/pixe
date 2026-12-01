import type { Message } from "@inngest/agent-kit";

/**
 * Keeps a network's history inside the model's context window.
 *
 * agent-kit hands every agent the full list of earlier results on every turn
 * (State.formatHistory maps all of them) - every file read, every verifyApp
 * report, for up to 40 turns. On an 8k-context model that overflows within a
 * few turns, and Ollama then silently drops the front of the prompt, which is
 * where the tool instructions are (T8).
 *
 * No model call: a summarising call would spend one of the day's 50 requests
 * to save tokens that cost nothing on a free model. Instead, in order, until
 * the history fits:
 *
 *   1. older tool results are cut to a short head + tail;
 *   2. older assistant text is cut the same way;
 *   3. the oldest turns are dropped whole - a tool call and its result always
 *      together, since a provider rejects a result without its call.
 *
 * The user's messages are never touched (they are the request and the
 * conversation), and the newest `keepRecent` messages stay verbatim: those are
 * what the agent is acting on right now.
 */

export const estimateTokens = (messages: readonly Message[]): number =>
  Math.round(messages.reduce((n, m) => n + messageChars(m), 0) / 4);

function messageChars(m: Message): number {
  if (m.type === "text") return typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length;
  if (m.type === "tool_call") return JSON.stringify(m.tools).length;
  if (m.type === "tool_result") return typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length;
  return JSON.stringify(m).length;
}

/** Keeps text out of the request and returns an id readToolOutput can read it back with. */
export type Archive = (text: string) => string;

const squeeze = (text: string, keep: number, what: string, archive?: Archive): string => {
  if (text.length <= keep) return text;
  const id = archive?.(text);
  const where = id ? ` - the full text is kept: readToolOutput({ "id": "${id}", "offset": 0, "length": null })` : "";
  return `${text.slice(0, Math.floor(keep * 0.7))}\n[Pixe: ${text.length - keep} characters of this earlier ${what} left out to save context${where}]\n${text.slice(text.length - Math.floor(keep * 0.3))}`;
};

function squeezeResult(m: Message, keep: number, archive?: Archive): Message {
  if (m.type !== "tool_result") return m;
  if (typeof m.content === "string") return { ...m, content: squeeze(m.content, keep, "tool result", archive) };
  // agent-kit wraps results as { data } or { error }.
  const c = m.content as { data?: unknown; error?: unknown } | null;
  if (c && typeof c === "object" && typeof c.data === "string") return { ...m, content: { ...c, data: squeeze(c.data, keep, "tool result", archive) } };
  const raw = JSON.stringify(m.content ?? "");
  return raw.length <= keep ? m : { ...m, content: squeeze(raw, keep, "tool result", archive) };
}

function squeezeAssistant(m: Message, keep: number, archive?: Archive): Message {
  if (m.type !== "text" || m.role !== "assistant" || typeof m.content !== "string") return m;
  return { ...m, content: squeeze(m.content, keep, "reply", archive) };
}

/** Dropped turns as plain text, for the archive. */
export function renderMessages(messages: readonly Message[]): string {
  return messages
    .map((m) => {
      if (m.type === "text") return `[${m.role}]\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`;
      if (m.type === "tool_call") return `[tool call] ${m.tools.map((t) => `${t.name}(${JSON.stringify(t.input)})`).join(", ")}`;
      if (m.type === "tool_result") {
        const c = m.content as { data?: unknown } | string | null;
        const body = typeof c === "string" ? c : typeof c?.data === "string" ? c.data : JSON.stringify(c);
        return `[result of ${m.tool.name}]\n${body}`;
      }
      return JSON.stringify(m);
    })
    .join("\n\n");
}

export interface BudgetReport {
  before: number;
  after: number;
  squeezed: number;
  dropped: number;
}

export function budgetHistory(
  history: readonly Message[],
  opts: { budgetTokens: number; keepRecent?: number; squeezeTo?: number; archive?: Archive },
): { history: Message[]; report: BudgetReport } {
  const keepRecent = opts.keepRecent ?? 6;
  const squeezeTo = opts.squeezeTo ?? 1_200;
  const before = estimateTokens(history);
  let out = [...history];
  const report: BudgetReport = { before, after: before, squeezed: 0, dropped: 0 };
  if (before <= opts.budgetTokens) return { history: out, report };

  const oldEnd = Math.max(0, out.length - keepRecent);

  // 1 + 2. Squeeze older tool results, then older assistant text.
  for (const pass of [squeezeResult, squeezeAssistant]) {
    for (let i = 0; i < oldEnd && estimateTokens(out) > opts.budgetTokens; i++) {
      const next = pass(out[i], squeezeTo, opts.archive);
      if (next !== out[i] && messageChars(next) < messageChars(out[i])) {
        out[i] = next;
        report.squeezed += 1;
      }
    }
  }

  // 3. Drop the oldest non-user turns, keeping calls with their results.
  const dropped: Message[] = [];
  let i = 0;
  while (estimateTokens(out) > opts.budgetTokens && i < out.length - keepRecent) {
    const m = out[i];
    if (m.type === "text" && m.role === "user") {
      i += 1;
      continue;
    }
    if (m.type === "tool_call") {
      const ids = new Set(m.tools.map((t) => t.id));
      // The call and every result that answers it go together.
      const group = [i];
      for (let j = i + 1; j < out.length; j++) {
        const r = out[j];
        if (r.type === "tool_result" && ids.has(r.tool.id)) group.push(j);
      }
      if (group.some((g) => g >= out.length - keepRecent)) {
        i += 1;
        continue;
      }
      dropped.push(...group.map((g) => out[g]));
      out = out.filter((_, k) => !group.includes(k));
      report.dropped += group.length;
      continue;
    }
    if (m.type === "tool_result") {
      // An orphaned result - its call is already gone. Never send one alone.
      dropped.push(out[i]);
      out.splice(i, 1);
      report.dropped += 1;
      continue;
    }
    dropped.push(out[i]);
    out.splice(i, 1);
    report.dropped += 1;
  }

  /*
   * 4. Last resort: the recent turns alone are over the budget (two large
   *    results on a small window). Cut their results too, the newest last -
   *    an over-long prompt is not sent "verbatim", it is truncated from the
   *    front by the server, which loses the instructions instead (T8).
   */
  for (let i = 0; i < out.length && estimateTokens(out) > opts.budgetTokens; i++) {
    const next = squeezeResult(out[i], squeezeTo, opts.archive);
    if (next !== out[i] && messageChars(next) < messageChars(out[i])) {
      out[i] = next;
      report.squeezed += 1;
    }
  }

  // A result whose call was dropped is invalid on every provider.
  const callIds = new Set(out.flatMap((m) => (m.type === "tool_call" ? m.tools.map((t) => t.id) : [])));
  const cleaned = out.filter((m) => m.type !== "tool_result" || callIds.has(m.tool.id));
  dropped.push(...out.filter((m) => !cleaned.includes(m)));
  report.dropped += out.length - cleaned.length;
  out = cleaned;

  if (report.dropped) {
    // Kept, not lost: the dropped turns go to the archive (Strands' context
    // offloader does the same), and the note says how to read them back.
    const id = opts.archive?.(renderMessages(dropped));
    out.splice(firstNonUser(out), 0, {
      type: "text",
      role: "user",
      content:
        `[Pixe: ${report.dropped} older messages of this run were left out to fit the model's context. ` +
        (id ? `They are kept: readToolOutput({ "id": "${id}", "offset": 0, "length": null }) reads them. ` : "") +
        `The files on disk are current - read them again if you need their contents.]`,
    });
  }
  report.after = estimateTokens(out);
  return { history: out, report };
}

function firstNonUser(history: Message[]): number {
  const i = history.findIndex((m) => !(m.type === "text" && m.role === "user"));
  return i === -1 ? history.length : i;
}

/**
 * The token budget for history on one turn: the window, less what the answer
 * may use, less the system prompt, with 20% headroom - the 80% trigger DeepSeek
 * Harness uses, since chars/4 is an estimate and tokenisers differ.
 */
export function historyBudget(contextWindow: number, maxOutputTokens: number, systemTokens: number): number {
  const reserve = Math.min(maxOutputTokens, Math.floor(contextWindow * 0.25));
  return Math.max(1_000, Math.floor(contextWindow * 0.8) - reserve - systemTokens);
}
