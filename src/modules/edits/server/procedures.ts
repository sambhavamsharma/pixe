import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { connectSandbox, IS_LOCAL_SANDBOX } from "@/inngest/sandbox";
import { readWorkspaceFiles } from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { JobError, runJob } from "@/lib/jobs";
import { editableFiles, locateElement } from "@/lib/source-edit";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * Changes made without a build: Undo on a reply, and the edits made directly
 * on the preview (text, images). Each one is checkpointed first, so it can be
 * taken back from the History tab, and is followed by a background
 * verification, so download and deploy unlock again on their own.
 */

const UPLOAD_NAME = /^[0-9a-f-]{36}\.(png|jpe?g|webp|gif|svg)$/;

async function ownedWebsite(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true, mode: true } });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  if (project.mode !== "website") throw new TRPCError({ code: "BAD_REQUEST", message: "Only a website project has a page to edit." });
  if (!IS_LOCAL_SANDBOX) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Editing the page directly needs the local sandbox." });
  return project;
}

/**
 * Queue the change for the worker (src/lib/edit-ops.ts, src/worker/) and wait
 * for its answer. Background checks on an older version are stopped first;
 * a build in progress is not, since it is still writing.
 */
async function queued<T>(projectId: string, kind: "edit-text" | "edit-image" | "undo", payload: unknown): Promise<T> {
  try {
    return await runJob<T>(projectId, kind, payload, "A build is still running on this project. Edit the page once it finishes.");
  } catch (e) {
    throw new TRPCError({ code: e instanceof JobError ? e.code : "INTERNAL_SERVER_ERROR", message: (e as Error).message });
  }
}

export const editsRouter = createTRPCRouter({
  /**
   * Undo the change a reply made: put back the version from just before the
   * run that wrote it. The restore is itself checkpointed, so Undo can be
   * undone from the History tab.
   */
  undo: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), messageId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      await ownedWebsite(input.projectId, ctx.auth.userId);
      return queued<{ written: number; deleted: number; undoCheckpointId: string }>(input.projectId, "undo", { messageId: input.messageId });
    }),

  /** Which messages can be undone: replies to a build after the first, with a snapshot to go back to. */
  undoable: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await prisma.project.findFirst({ where: { id: input.projectId, userId: ctx.auth.userId }, select: { id: true, mode: true } });
    if (!project || project.mode !== "website") return [] as string[];
    const [results, preRuns] = await Promise.all([
      prisma.message.findMany({
        where: { projectId: project.id, role: "ASSISTANT", type: { in: ["RESULT", "PARTIAL"] }, fragment: { isNot: null } },
        orderBy: { createdAt: "asc" },
        select: { id: true, createdAt: true },
      }),
      prisma.checkpoint.findMany({ where: { projectId: project.id, kind: "pre-run" }, select: { createdAt: true } }),
    ]);
    // The first build has nothing before it worth returning to: undoing it would leave the empty template.
    return results
      .slice(1)
      .filter((m) => preRuns.some((c) => c.createdAt < m.createdAt))
      .map((m) => m.id);
  }),

  /** Change a piece of text on the page, in the source, with no model. */
  replaceText: protectedProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        route: z.string().max(500).default("/"),
        before: z.string().min(1).max(2000),
        after: z.string().max(2000),
        /** The clicked element's classes, to tell apart the same text in several places. */
        className: z.string().max(2000).nullable().default(null),
        /** The page regions around it (header, footer, nav...), nearest first. */
        landmarks: z.array(z.enum(["header", "footer", "nav", "aside", "main"])).max(5).default([]),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await ownedWebsite(input.projectId, ctx.auth.userId);
      const after = input.after.replace(/\s+/g, " ").trim();
      if (!after) throw new TRPCError({ code: "BAD_REQUEST", message: "Text cannot be empty - delete the element from the chat instead." });
      if (after === input.before.replace(/\s+/g, " ").trim()) return { file: null, places: 0, undoCheckpointId: null };

      const result = await queued<{ file: string; places: number; undoCheckpointId: string }>(input.projectId, "edit-text", {
        route: input.route,
        before: input.before,
        after,
        className: input.className,
        landmarks: input.landmarks,
      });
      return result;
    }),

  /** Swap a photo for one the user dropped on it. */
  replaceImage: protectedProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        src: z.string().min(1).max(4000),
        upload: z.string().regex(UPLOAD_NAME, "not an uploaded image"),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await ownedWebsite(input.projectId, ctx.auth.userId);
      return queued<{ places: number; files: string[]; undoCheckpointId: string }>(input.projectId, "edit-image", { src: input.src, upload: input.upload });
    }),

  /** For a change the model has to make: where a clicked element most likely lives. */
  locate: protectedProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        route: z.string().max(500).default("/"),
        text: z.string().max(2000).nullable(),
        className: z.string().max(2000).nullable(),
        elementId: z.string().max(200).nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await ownedWebsite(input.projectId, ctx.auth.userId);
      const sandbox = await connectSandbox(`local:${input.projectId}`, input.projectId);
      const source = editableFiles(await readWorkspaceFiles(sandbox));
      return { files: locateElement(source, { text: input.text, className: input.className, id: input.elementId }, input.route) };
    }),
});
