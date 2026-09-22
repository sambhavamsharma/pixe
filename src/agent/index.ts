import prisma from "@/lib/db";
import { runAgentTask } from "./run-task";
import { runWebsiteTask } from "./run-website-task";

/**
 * Dispatch a task to the pipeline for the project's mode.
 *
 *   "repo"    — change an existing Git repository (explore -> plan -> edit ->
 *               verify), producing a branch and a diff.
 *   "website" — build a new Next.js app in a sandbox (plan -> code -> design ->
 *               verify), producing a live preview.
 *
 * Both share the provider layer, auth, persistence and the activity feed; they
 * differ in their workspace, prompts, verification and output.
 */
export async function runProjectTask(input: {
  projectId: string;
  value: string;
}) {
  const project = await prisma.project.findUnique({
    where: { id: input.projectId },
    select: { mode: true },
  });

  if (project?.mode === "website") {
    return runWebsiteTask(input);
  }

  return runAgentTask(input);
}

export { runAgentTask, runWebsiteTask };
