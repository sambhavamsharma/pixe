import { createNetwork, createState, type Agent, type StateData } from "@inngest/agent-kit";

import { lastAssistantTextMessageContent } from "@/inngest/utils";
import { currentProjectId } from "@/lib/run-context";

import { createRunHarness } from "./harness";

/**
 * Run one agent until it is done, with its tool results in its history.
 *
 * `agent.run(input, { maxIter })` looks like the way to let an agent work
 * through several tool calls, and it is not: between iterations agent-kit
 * keeps only the model's own output as history, not the tool results. The
 * model never sees what readFile returned, and an OpenAI-compatible provider
 * rejects the second request outright, because an assistant tool call must be
 * followed by its result ("Provider returned error"). The repair agent and the
 * visual refinement agent both ran that way.
 *
 * A network keeps every result - tool results included - in its state and
 * rebuilds the history from it each turn, which is how the build agents have
 * always worked. So a single agent runs in a one-agent network, with the same
 * kind of deterministic router: stop at the done tag, stop when a turn calls
 * no tool (the model has stopped working), stop at the budget.
 */
export async function runAgentToCompletion<T extends StateData>(
  agent: Agent<T>,
  input: string,
  opts: { maxIter: number; state: T; doneTag: string; name?: string },
): Promise<{ turns: number; finished: boolean; state: T }> {
  let turns = 0;
  let finished = false;
  // The same harness as the build networks - traced tools, cut results,
  // repeat reminders, history fitted to the window - when the call belongs
  // to a project (the repair and visual refinement agents always do).
  const projectId = currentProjectId();
  if (projectId) createRunHarness({ projectId }).harnessAgent(agent);
  const network = createNetwork<T>({
    name: opts.name ?? `${agent.name}-loop`,
    agents: [agent],
    maxIter: opts.maxIter,
    defaultState: createState<T>(opts.state),
    router: ({ callCount, lastResult }) => {
      if (callCount === 0 || !lastResult) return agent;
      turns = callCount;
      const text = lastAssistantTextMessageContent(lastResult);
      if (text?.includes(opts.doneTag)) {
        finished = true;
        return undefined;
      }
      // A turn with no tool call is an answer, not progress.
      if (!lastResult.toolCalls.length) return undefined;
      return agent;
    },
  });
  const run = await network.run(input);
  return { turns, finished, state: run.state.data };
}
