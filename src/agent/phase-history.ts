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
