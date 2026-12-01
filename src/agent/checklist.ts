import { createTool, type StateData, type Tool } from "@inngest/agent-kit";
import { z } from "zod";

import { noteActivity } from "@/lib/run-context";
import { toolParams } from "@/lib/tool-schema";

/**
 * A checklist the agents keep while they build.
 *
 * A plan used to be free text. By turn 15 a small model had lost it, and
 * nothing outside the model knew which pages were finished: the coder printed
 * <task_summary> with the contact page never written, and only verification
 * (if it happened to cover that page) noticed. Strands' todos keep a task list
 * in agent state and show the current version to the model before every call;
 * this is that, for the network:
 *
 *   - the planner writes it, the builders update it (updateChecklist replaces
 *     the whole list, so there is never a stale copy);
 *   - every turn of those agents gets the current list in its system prompt;
 *   - the activity feed says "3 of 5 done", so the person waiting sees real
 *     progress instead of "Writing the pages";
 *   - a finish with items still pending is sent back once or twice with the
 *     pending items named (CHECKLIST_NUDGES) - bounded, because a model that
 *     will not finish must not hold the run until the turn budget is gone.
 *
 * Measured cost: the list is a few hundred characters per turn. Whether it
 * pays for itself is an eval question (src/evals); PIXE_CHECKLIST=off turns it
 * off for the comparison.
 */

export const CHECKLIST_STATUSES = ["pending", "in_progress", "done", "skipped"] as const;
export type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number];
export interface ChecklistItem {
  task: string;
  status: ChecklistStatus;
}

export interface ChecklistState extends StateData {
  checklist?: ChecklistItem[];
  checklistNudges?: number;
}

export const CHECKLIST_NUDGES = 2;
const MAX_ITEMS = 15;
const MAX_TASK = 120;

export const checklistEnabled = (): boolean => process.env.PIXE_CHECKLIST !== "off";

export const pendingItems = (list: readonly ChecklistItem[] | undefined): ChecklistItem[] =>
  (list ?? []).filter((i) => i.status === "pending" || i.status === "in_progress");

export function renderChecklist(list: readonly ChecklistItem[]): string {
  return list.map((i) => `[${i.status === "in_progress" ? "in progress" : i.status}] ${i.task}`).join("\n");
}

export function progressLabel(list: readonly ChecklistItem[]): string {
  const counted = list.filter((i) => i.status !== "skipped");
  return `${counted.filter((i) => i.status === "done").length} of ${counted.length} done`;
}

export function createChecklistTool<S extends ChecklistState>() {
  return createTool({
    name: "updateChecklist",
    description:
      "Keep the build's checklist: one short item per page, section or feature still to make. Send the WHOLE list every time - it replaces the old one. " +
      'Mark an item "done" as soon as it is finished, "in_progress" while you work on it, "skipped" if it turned out not to be needed.',
    parameters: toolParams({
      items: z
        .array(z.object({ task: z.string(), status: z.enum(CHECKLIST_STATUSES) }))
        .describe(`At most ${MAX_ITEMS} items`),
    }),
    handler: async ({ items }, { network }: Tool.Options<S>) => {
      if (!network) return "Error: no run to keep a checklist for.";
      const list = (items ?? [])
        .slice(0, MAX_ITEMS)
        .map((i) => ({ task: String(i.task ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TASK), status: i.status }))
        .filter((i) => i.task && CHECKLIST_STATUSES.includes(i.status));
      if (!list.length) return "Error: the checklist is empty. Send every item, with its status.";
      network.state.data.checklist = list;
      void noteActivity("plan", `Checklist: ${progressLabel(list)}`, renderChecklist(list));
      const pending = pendingItems(list);
      return `Checklist saved (${progressLabel(list)}).` + (pending.length ? ` Next: ${pending[0].task}.` : " Everything on it is done.");
    },
  });
}

/** The block added to the system prompt of an agent that keeps the checklist. */
export function checklistPrompt(data: ChecklistState | undefined, opts: { planner: boolean }): string {
  const list = data?.checklist;
  if (!list?.length) {
    return opts.planner
      ? "Checklist: also write your plan as a checklist with updateChecklist - one item per page or feature, all pending."
      : "";
  }
  const pending = pendingItems(list);
  const head =
    (data?.checklistNudges ?? 0) > 0 && pending.length
      ? `You said you were finished, but these checklist items are still open. Finish them, or mark them "skipped" if they are not needed, then finish again:\n`
      : "Checklist (keep it current with updateChecklist as you finish items):\n";
  return head + renderChecklist(list);
}

/**
 * Called by a router when an agent says it is done: true means "not yet" -
 * the pending items go back to it, at most CHECKLIST_NUDGES times.
 */
export function shouldSendBack(data: ChecklistState): boolean {
  if (!checklistEnabled()) return false;
  if (!pendingItems(data.checklist).length) return false;
  if ((data.checklistNudges ?? 0) >= CHECKLIST_NUDGES) return false;
  data.checklistNudges = (data.checklistNudges ?? 0) + 1;
  return true;
}
