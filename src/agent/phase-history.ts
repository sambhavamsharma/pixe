import type { Message } from "@inngest/agent-kit";

/**
 * Each phase sees its own work in full, and only the reports of the others.
 *
 * agent-kit hands every agent the whole network history: the request, then
 * every earlier turn of every agent, tool calls and tool results included. So
 * the repo editor read every file the explorer read, and the website QA agent
 * carried the planner's and the scaffolder's tool traffic - context it pays
 * for on every turn and does not need: what an earlier phase concluded is in
 * its text (the findings, the plan, "<scaffold_ready>"), and what it wrote is
 * on disk.
 *
 * Strands' subagent works the same way - a fresh conversation that hands back
 * only its final report. Here, for the agent about to run:
 *
 *   - the initial messages (the conversation and the request) are kept;
 *   - its own turns, and those of agents in its group, are kept whole;
 *   - other agents' turns keep their text and lose their tool calls and
 *     results - always together, so no provider sees a result without the
 *     call it answers.
 *
 * Agents that hand work back and forth share a group (the website coder and
 * QA agent alternate on the same files). No model call, no state change: the
 * full history stays in the network for the trace and for any later phase.
 */

export interface PhaseResult {
  agentName: string;
  output: Message[];
  toolCalls: Message[];
}

export const phaseScopingEnabled = (): boolean => process.env.PIXE_PHASE_SCOPE !== "off";

export function sameGroup(a: string, b: string, groups: readonly (readonly string[])[]): boolean {
  if (a === b) return true;
  return groups.some((g) => g.includes(a) && g.includes(b));
}

/** The turn added when a conversation would otherwise end on the model's own words. */
export const CONTINUE_TURN =
  "Carry on with your part now, following your instructions above: use your tools to act, " +
  "and when your part is done, finish the way your instructions say.";

const isUserText = (m: Message, text?: string) =>
  m.type === "text" && m.role === "user" && (text === undefined || m.content === text);

/**
 * Make the request one a chat model can answer.
 *
 * Two things went wrong on every repo run with a local model (Pixe Bench, 16
 * of 19 replies empty on two different models):
 *
 *   - The conversation ended on an assistant message - the previous phase's
 *     plan, kept as a report, or the agent's own text-only reply. A chat model
 *     shown a conversation that ends on its own turn has nothing to add, and
 *     returns an empty message with no tool call, every time.
 *   - The request was sent twice: agent-kit puts it in the prompt, and the
 *     network's initial messages carry it again at the head of the history.
 *
 * So: drop the history's copy of a request the prompt already has, and when
 * the result would end on an assistant text message, add a user turn that
 * hands the agent its part. A history ending on a tool result is left alone -
 * that is the model's cue to continue on its own.
 */
export function endOnUserTurn(prompt: readonly Message[], history: readonly Message[], turn: string = CONTINUE_TURN): Message[] {
  const asked = prompt.filter((m) => isUserText(m)).map((m) => (m as { content: unknown }).content);
  const out: Message[] = [];
  let deduped = false;
  for (const m of history) {
    if (!deduped && isUserText(m) && asked.includes((m as { content: unknown }).content)) {
      deduped = true;
      continue;
    }
    out.push(m);
  }
  const last = out.length ? out[out.length - 1] : prompt[prompt.length - 1];
  if (last && last.type === "text" && last.role === "assistant") {
    out.push({ type: "text", role: "user", content: turn || CONTINUE_TURN } as Message);
  }
  return out;
}

export function scopeHistory(
  initial: readonly Message[],
  results: readonly PhaseResult[],
  agent: string,
  groups: readonly (readonly string[])[] = [],
): { history: Message[]; hidden: number } {
  const history: Message[] = [...initial];
  let hidden = 0;
  for (const r of results) {
    if (sameGroup(r.agentName, agent, groups)) {
      history.push(...r.output, ...r.toolCalls);
      continue;
    }
    for (const m of r.output) {
      if (m.type === "text" && (typeof m.content !== "string" || m.content.trim())) history.push(m);
      else hidden += 1;
    }
    hidden += r.toolCalls.length;
  }
  return { history, hidden };
}
