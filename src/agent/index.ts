import prisma from "@/lib/db";
import { runAgentTask } from "./run-task";
import { runChatTask } from "./run-chat-task";
import { runWebsiteTask } from "./run-website-task";

/**
 * Dispatch a task to the pipeline for the project's mode.
 *
 *   "chat"    — a plain conversation; no tools, no sandbox.
 *   "website" — build a new Next.js app in a sandbox (plan -> code -> design ->
 *               verify), producing a live preview.
 *   "repo"    — change an existing Git repository (explore -> plan -> edit ->
 *               verify), producing a branch and a diff.
 *
 * All three share the provider layer, auth, persistence and the chat UI; they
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

  switch (project?.mode) {
    case "website":
      return runWebsiteTask(input);
    case "repo":
      return runAgentTask(input);
    default:
      return runChatTask(input);
  }
}

export { runAgentTask, runChatTask, runWebsiteTask };
