import { createAgent } from "@inngest/agent-kit";

import type { AgentRepairResult } from "@/lib/repair/engine";

import { runAgentToCompletion } from "./agent-loop";
import { createWebsiteTools, type WebsiteToolState } from "./website-tools";
import { statusOf } from "@/lib/provider-error";

/**
 * The repair agent: a narrow coding agent that is handed findings with their
 * evidence and asked to fix exactly those.
 *
 * It reuses the website tools (so its writes go through the same guards and
 * land in the same live-file record as a build's) and the QA agent's habits,
 * but it does not decide whether it succeeded. Its turn ends at <repair_done>
 * or its iteration budget; the repair loop then re-verifies and keeps or
 * reverts the change on the evidence.
 */

const REPAIR_SYSTEM = `
You are a build engineer fixing specific, already-diagnosed problems in a
Next.js app. Each problem comes with the evidence that found it: compiler
output, a dev-server log, a browser stack trace, an HTTP status.

The project is the current directory. Every path is relative to it: app/,
components/ui/ (the shadcn components), lib/, prisma/. There is no /workspace.

Work like this:
1. Read the evidence. The cause is usually stated in it.
2. Read the file it points at with readFile before changing anything.
3. Make the smallest change that removes the cause. Do not restyle, rename,
   reorganise or "improve" anything else - every changed file is re-verified,
   and a change that breaks something that worked is thrown away.
4. Call verifyApp.
5. Reply with exactly <repair_done> when verifyApp reports OK, or when you have
   done what you can.

Common causes:
- "Cannot find module './x'": the file was never written. Write it, at the
  exact path given.
- "has no exported member": the import name is wrong. lucide-react has no
  GitHub, Linkedin or Twitter icon; use an inline <svg>.
- A page that throws in the browser: guard the value that is undefined, or
  move browser-only code into a useEffect in a "use client" component.
- A route returning 500: the dev-server output names the file and line.
`.trim();

type RepairState = WebsiteToolState;

const explainProviderError = (error: unknown) => {
  const raw = (error as Error)?.message ?? String(error);
  // A field on the error, not a pattern in its text - see provider-error.ts.
  const status = statusOf(error);
  if (status === "402") return "The model provider is out of credits (402).";
  if (status === "401" || status === "403") return `The model provider rejected the API key (${status}).`;
  if (status === "429") return "The model provider rate-limited the repair (429).";
  return `The model provider failed: ${raw.slice(0, 300)}`;
};

export function makeAgentRepairer(args: {
  projectId: string;
  sandboxId: string;
  /** makeModelFactory(...) result. */
  model: (modelId: string, temperature?: number, maxTokens?: number) => unknown;
  codingModel: string;
  maxIter: number;
  verify: () => Promise<{ passed: boolean; report: string }>;
  logActivity: (phase: string, label: string, detail?: string) => Promise<void>;
}): (instructions: string) => Promise<AgentRepairResult> {
  const tools = createWebsiteTools<RepairState>({
    projectId: args.projectId,
    sandboxId: args.sandboxId,
    logActivity: args.logActivity,
    verify: args.verify,
  });

  return async (instructions: string) => {
    const agent = createAgent<RepairState>({
      name: "repair-agent",
      description: "Fixes diagnosed problems, then verifies",
      system: REPAIR_SYSTEM,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      model: args.model(args.codingModel, 0.1) as any,
      tools: [tools.readFileTool, tools.createOrUpdateFilesTool, tools.terminalTool, tools.verifyAppTool],
    });
    try {
      await runAgentToCompletion(agent, instructions, {
        maxIter: args.maxIter,
        state: { files: {}, buildPassed: undefined },
        doneTag: "<repair_done>",
      });
      return {};
    } catch (e) {
      return { error: explainProviderError(e) };
    }
  };
}
