import { createTool, type Agent, type Message, type NetworkRun, type StateData } from "@inngest/agent-kit";
import { z } from "zod";

import { appendTrace, noteAgent } from "@/lib/call-trace";
import { MAX_TOKENS_CAP } from "@/lib/model";
import { ablatePrompt, ablationFromEnv } from "@/lib/prompt-ablation";
import { currentRunId, noteActivity } from "@/lib/run-context";
import { toolParams } from "@/lib/tool-schema";

import { checklistEnabled, checklistPrompt, createChecklistTool, type ChecklistState } from "./checklist";
import { budgetHistory, estimateTokens, historyBudget } from "./history-budget";
import { endOnUserTurn, phaseScopingEnabled, scopeHistory, type PhaseResult } from "./phase-history";
import { loadSkills, SkillSession, skillsPrompt } from "./skills";
import { DEFAULT_PIPELINE, SMALL_CONTEXT_PIPELINE, ToolPipeline } from "./tool-pipeline";

/**
 * Everything a run does around its agents, in one place.
 *
 * Each runner builds one harness per run and passes every agent through
 * `harnessAgent`. That:
 *   - notes which agent is asking, for the model-call trace;
 *   - removes ablated prompt sections (PIXE_PROMPT_ABLATE, src/lib/prompt-ablation.ts);
 *   - adds the run's extra system text - lessons from earlier runs, the
 *     repository's own AGENTS.md - read fresh on every turn;
 *   - gives each agent its own phase's history and only the other phases'
 *     reports (phase-history.ts), then fits that into the model's context
 *     window (history-budget.ts) - what is cut or dropped is kept on disk;
 *   - keeps the run's checklist (checklist.ts) and offers skills (skills.ts);
 *   - puts every tool through the pipeline (tool-pipeline.ts), and gives any
 *     agent that reads files a way to page through a result that was cut.
 *
 * agent-kit has no middleware, but an agent's `onStart` may replace both its
 * prompt and its history, and its tools are a Map - both are used here, so the
 * runners keep defining agents exactly as before.
 */

/** What a context window is assumed to be when the provider did not say. */
const DEFAULT_CONTEXT = Number(process.env.PIXE_DEFAULT_CONTEXT ?? 32_768);

const windows = globalThis as unknown as { __pixeContextWindow?: Map<string, number> };
windows.__pixeContextWindow ??= new Map();

/** Set by runProjectTask from the capability check, which asked the provider. */
export function noteContextWindow(projectId: string, tokens: number | null | undefined): void {
  if (tokens && tokens > 0) windows.__pixeContextWindow!.set(projectId, tokens);
  else windows.__pixeContextWindow!.delete(projectId);
}

export function contextWindowFor(projectId: string, fallback = DEFAULT_CONTEXT): number {
  return windows.__pixeContextWindow!.get(projectId) ?? fallback;
}

export interface RunHarnessOptions {
  projectId: string;
  /** Extra system text, re-read every turn. Empty string adds nothing. */
  extraSystem?: (agentName: string, network: NetworkRun<StateData> | undefined) => Promise<string> | string;
  /** Agents that share their full history with each other (they work on the same thing in turns). */
  phaseGroups?: string[][];
  /** Agents that keep the checklist, and which of them write it first. */
  checklist?: { keepers: string[]; planners: string[] };
  /** Offer the shipped skills (src/skills). Default true. */
  skills?: boolean;
  /** Override the context window (tests). */
  contextWindow?: number;
  /**
   * What to say when an agent's conversation would end on its own words.
   * Return nothing for the generic hand-back (phase-history.ts CONTINUE_TURN).
   */
  continueTurn?: (agentName: string, network: NetworkRun<StateData> | undefined) => string | undefined | Promise<string | undefined>;
  /** Agents that read files get readToolOutput. */
  readTools?: string[];
}

export interface RunHarness {
  pipeline: ToolPipeline;
  contextWindow: number;
  /** The section ids the ablation actually removed, by agent. */
  ablated: Map<string, string[]>;
  harnessAgent<T extends StateData>(agent: Agent<T>): Agent<T>;
}

const READ_TOOLS = ["readFile", "readFiles", "searchRepo", "terminal", "runCommand", "runChecks", "verifyApp", "verifyIntegration"];

export function createRunHarness(opts: RunHarnessOptions): RunHarness {
  const runId = currentRunId();
  const contextWindow = opts.contextWindow ?? contextWindowFor(opts.projectId);
  const small = contextWindow <= 16_384;
  const skills = opts.skills === false || process.env.PIXE_SKILLS === "off" ? null : new SkillSession(loadSkills());
  const checklist = opts.checklist && checklistEnabled() ? opts.checklist : null;
  const checklistTool = checklist ? createChecklistTool<ChecklistState>() : null;
  const loadSkillTool = skills?.skills.length ? skills.loadSkillTool() : null;
  const pipeline = new ToolPipeline({
    ...DEFAULT_PIPELINE,
    ...(small ? SMALL_CONTEXT_PIPELINE : {}),
    projectId: opts.projectId,
    runId,
    onReminder: (agent, tool, count) => {
      void noteActivity("retry", `${agent} repeated ${tool} ${count} times`, "Reminded it to change approach");
    },
    after: skills ? [skills.triggerHook()] : [],
  });
  const ablate = ablationFromEnv();
  const ablated = new Map<string, string[]>();
  const readToolNames = opts.readTools ?? READ_TOOLS;

  const readToolOutput = pipeline.wrap(
    createTool({
      name: "readToolOutput",
      description:
        "Read part of an earlier tool result that was too long to show in full. Use the id and offset given in the note where it was cut.",
      parameters: toolParams({
        id: z.string(),
        offset: z.number().nullable().describe("Character offset to start from; null for 0"),
        length: z.number().nullable().describe("How many characters; null for 6000"),
      }),
      handler: async ({ id, offset, length }) => pipeline.readSpill(id, offset ?? 0, length ?? 6_000),
    }),
  );

  let lastBudgetNote = 0;

  function harnessAgent<T extends StateData>(agent: Agent<T>): Agent<T> {
    // Every tool through the pipeline.
    for (const [name, tool] of [...agent.tools.entries()]) agent.tools.set(name, pipeline.wrap(tool));
    if ([...agent.tools.keys()].some((n) => readToolNames.includes(n)) && !agent.tools.has("readToolOutput")) {
      agent.tools.set("readToolOutput", readToolOutput as never);
    }
    const keepsChecklist = Boolean(checklistTool && checklist?.keepers.includes(agent.name));
    if (keepsChecklist && !agent.tools.has("updateChecklist")) agent.tools.set("updateChecklist", pipeline.wrap(checklistTool!) as never);
    const hasSkills = Boolean(loadSkillTool && skills?.hasSkillsFor(agent.name));
    if (hasSkills && !agent.tools.has("loadSkill")) agent.tools.set("loadSkill", pipeline.wrap(loadSkillTool!) as never);

    const existing = agent.lifecycles as Agent.Lifecycle<T> | undefined;
    const previousStart = existing?.onStart;
    agent.lifecycles = {
      ...(existing ?? {}),
      onStart: async (args) => {
        const started = previousStart ? await previousStart(args) : { prompt: args.prompt, history: args.history ?? [] };
        let prompt = started.prompt;
        let history = started.history ?? [];
        noteAgent(opts.projectId, agent.name);
        appendTrace(opts.projectId, runId, { kind: "note", agent: agent.name, label: "agent: turn started" });
        const network = args.network as NetworkRun<StateData> | undefined;

        // This phase's own work in full; other phases by their reports only.
        if (network && phaseScopingEnabled()) {
          history = scopeHistory(
            network.state.messages,
            network.state.results as unknown as PhaseResult[],
            agent.name,
            opts.phaseGroups ?? [],
          ).history;
        }

        // Ablation and the run's extra system text, on the system message.
        const extra = [
          opts.extraSystem ? await opts.extraSystem(agent.name, network) : "",
          keepsChecklist ? checklistPrompt(network?.state.data as ChecklistState | undefined, { planner: checklist!.planners.includes(agent.name) }) : "",
          hasSkills ? skillsPrompt(skills!.skills, agent.name) : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        prompt = prompt.map((m) => {
          if (m.type !== "text" || m.role !== "system" || typeof m.content !== "string") return m;
          let content = m.content;
          if (ablate.length) {
            const r = ablatePrompt(content, ablate);
            content = r.prompt;
            if (r.removed.length) ablated.set(agent.name, r.removed);
          }
          if (extra) content = `${content}\n\n${extra}`;
          return { ...m, content };
        });

        // The history, fitted to the window.
        const budget = historyBudget(contextWindow, MAX_TOKENS_CAP, estimateTokens(prompt));
        // What is cut or dropped is kept, readable with readToolOutput.
        const fitted = budgetHistory(history, { budgetTokens: budget, archive: (text) => pipeline.spill(text) });
        if (fitted.report.squeezed || fitted.report.dropped) {
          history = fitted.history;
          appendTrace(opts.projectId, runId, {
            kind: "note",
            agent: agent.name,
            label: "history fitted to the context window",
            detail: `${fitted.report.before} → ${fitted.report.after} est. tokens (budget ${budget}); ${fitted.report.squeezed} cut, ${fitted.report.dropped} dropped`,
          });
          if (Date.now() - lastBudgetNote > 60_000) {
            lastBudgetNote = Date.now();
            void noteActivity("context", "Trimmed older history to fit the model", `${fitted.report.before} → ${fitted.report.after} est. tokens`);
          }
        }
        // Never end on the model's own turn, and never send the request twice.
        history = endOnUserTurn(prompt, history, await opts.continueTurn?.(agent.name, network));
        return { prompt, history, stop: false };
      },
    } as Agent.Lifecycle<T>;
    return agent;
  }

  return { pipeline, contextWindow, ablated, harnessAgent };
}

export type { Message };
