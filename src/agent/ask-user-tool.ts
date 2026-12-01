import { createTool, type StateData, type Tool } from "@inngest/agent-kit";
import { z } from "zod";

import { toolParams } from "@/lib/tool-schema";

/**
 * Lets a planner stop and ask the user one question.
 *
 * A request that leaves a decision open - which of two pages, which database,
 * keep or replace the existing styles - used to be guessed at, and a wrong
 * guess cost the whole build. HiL-Bench found frontier agents drop sharply
 * when a task hides a blocker they could only learn by asking.
 *
 * Only the planners get it (website planning-agent, repo plan-agent): that is
 * where intent is decided, and every other phase should act. One question per
 * run. Calling it ends the run cleanly - the router sees `question` and stops,
 * the runner saves a QUESTION message (the project page shows the options as
 * buttons), and the user's answer is an ordinary next message that the run
 * after this one reads in its history. Nothing waits in memory for an answer,
 * so a question costs no worker slot and survives a restart.
 *
 * Switched off where nobody can answer: the eval runner and fast mode set
 * PIXE_ALLOW_QUESTIONS=false / do not attach it.
 */

export interface AskUserState extends StateData {
  question?: { text: string; options: string[] } | null;
}

export const questionsAllowed = (): boolean => (process.env.PIXE_ALLOW_QUESTIONS ?? "true") !== "false";

export function createAskUserTool<S extends AskUserState>() {
  return createTool({
    name: "askUser",
    description:
      "Ask the user ONE question when the request leaves a decision open that you cannot reasonably make yourself and that would change what gets built. " +
      "This ends the run until they answer, so do not use it for anything you can decide, look up, or fix later. Offer 2-4 short options when you can.",
    parameters: toolParams({
      question: z.string().describe("One clear question"),
      options: z.array(z.string()).nullable().describe("2-4 short suggested answers, or null"),
    }),
    handler: async ({ question, options }, { network }: Tool.Options<S>) => {
      if (!network) return "Error: no run to pause.";
      if (network.state.data.question) return "You have already asked a question in this run. Stop now and wait for the answer.";
      const text = question.trim().slice(0, 600);
      if (!text) return "Error: the question is empty.";
      network.state.data.question = { text, options: (options ?? []).slice(0, 4).map((o) => o.slice(0, 120)) };
      return "Your question has been sent to the user. Stop now: the run ends here and continues when they answer.";
    },
  });
}
