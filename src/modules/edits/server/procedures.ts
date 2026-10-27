import fs from "node:fs/promises";
import path from "node:path";

import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { verifyInBackground } from "@/agent/run-quality-task";
import { connectSandbox, getSandboxUrl, IS_LOCAL_SANDBOX } from "@/inngest/sandbox";
import { createCheckpoint, readWorkspaceFiles } from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { restoreCheckpoint } from "@/lib/restore";
import { claimFromBackground, isRunActive, markRunActive, markRunFinished, recordLiveFile } from "@/lib/run-context";
import { finishRun, startRun } from "@/lib/run-records";
import {
  applyMatches,
  editableFiles,
  encodeReplacement,
  findImageReferences,
  findText,
  imageSourceCandidates,
  locateElement,
  pickMatch,
  replaceImageReference,
} from "@/lib/source-edit";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * Changes made without a build: Undo on a reply, and the edits made directly
 * on the preview (text, images). Each one is checkpointed first, so it can be
 * taken back from the History tab, and is followed by a background
 * verification, so download and deploy unlock again on their own.
 */

const UPLOAD_NAME = /^[0-9a-f-]{36}\.(png|jpe?g|webp|gif|svg)$/;
const UPLOAD_DIR = path.join(process.cwd(), ".uploads");

async function ownedWebsite(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true, mode: true } });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  if (project.mode !== "website") throw new TRPCError({ code: "BAD_REQUEST", message: "Only a website project has a page to edit." });
  if (!IS_LOCAL_SANDBOX) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Editing the page directly needs the local sandbox." });
  return project;
}

/**
 * The project to ourselves for one edit. Background checks on an older
 * version are stopped (they describe a page about to change); a build in
 * progress is not, since it is still writing.
 */
async function takeProject(projectId: string) {
  const takeover = claimFromBackground(projectId);
  if (takeover) await takeover;
  else if (isRunActive(projectId)) {
    throw new TRPCError({ code: "CONFLICT", message: "A build is still running on this project. Edit the page once it finishes." });
  }
  markRunActive(projectId);
}

async function withEdit<T>(projectId: string, label: string, fn: (ctx: { generation: number; files: Record<string, string>; sandbox: Awaited<ReturnType<typeof connectSandbox>> }) => Promise<T>) {
  await takeProject(projectId);
  let runId: string | null = null;
  try {
    const started = await startRun(projectId, "edit");
    runId = started.runId;
    const sandbox = await connectSandbox(`local:${projectId}`, projectId);
    const files = await readWorkspaceFiles(sandbox);
    const before = await createCheckpoint({ projectId, kind: "pre-edit", label: `Before ${label}`, files, generation: started.generation, runId });
    const result = await fn({ generation: started.generation, files, sandbox });
    await finishRun(runId, "completed");
    return { ...result, undoCheckpointId: before.id };
  } catch (e) {
    await finishRun(runId, "failed", (e as Error).message);
    throw e;
  } finally {
    markRunFinished(projectId);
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
      const message = await prisma.message.findFirst({
        where: { id: input.messageId, projectId: input.projectId, role: "ASSISTANT", type: "RESULT" },
        select: { createdAt: true, content: true },
      });
      if (!message) throw new TRPCError({ code: "NOT_FOUND", message: "That reply was not found." });
      // The snapshot its run took before writing anything - the newest one older than the reply.
      const before = await prisma.checkpoint.findFirst({
        where: { projectId: input.projectId, kind: "pre-run", createdAt: { lt: message.createdAt } },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (!before) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "There is no saved version from before this change to go back to." });

      await takeProject(input.projectId);
      markRunFinished(input.projectId); // restoreCheckpoint marks it again for its own duration.
      const result = await restoreCheckpoint(input.projectId, before.id, "Undid a change");
      if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "The saved version could not be read." });
      await prisma.message.create({
        data: {
          projectId: input.projectId,
          role: "ASSISTANT",
          type: "RESULT",
          content: `Undone - the site is back to how it was before that change (${result.written.length} file(s) restored${result.deleted.length ? `, ${result.deleted.length} removed` : ""}). Use History to redo it.`,
        },
      });
      verifyInBackground(input.projectId);
      return { written: result.written.length, deleted: result.deleted.length, undoCheckpointId: result.undoCheckpointId };
    }),

  /** Which messages can be undone: replies to a build after the first, with a snapshot to go back to. */
  undoable: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await prisma.project.findFirst({ where: { id: input.projectId, userId: ctx.auth.userId }, select: { id: true, mode: true } });
    if (!project || project.mode !== "website") return [] as string[];
    const [results, preRuns] = await Promise.all([
      prisma.message.findMany({
        where: { projectId: project.id, role: "ASSISTANT", type: "RESULT", fragment: { isNot: null } },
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

      const result = await withEdit(input.projectId, "editing text", async ({ files, sandbox }) => {
        const source = editableFiles(files);
        const picked = pickMatch(findText(source, input.before), source, { className: input.className, landmarks: input.landmarks });
        if ("error" in picked) throw new TRPCError({ code: "PRECONDITION_FAILED", message: picked.error });
        // pickMatch only ever returns places in one file.
        const file = picked.matches[0].file;
        const next = applyMatches(source[file], picked.matches, (m) => encodeReplacement(after, m));
        await sandbox.files.write(file, next);
        await recordLiveFile(input.projectId, file, next);
        await prisma.activityEvent.create({
          data: {
            projectId: input.projectId,
            phase: "done",
            label: "Edited text on the page",
            detail: `${file}${picked.matches.length > 1 ? ` (${picked.matches.length} places)` : ""}: "${after.slice(0, 80)}"`,
          },
        });
        return { file, places: picked.matches.length };
      });
      verifyInBackground(input.projectId);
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
      const data = await fs.readFile(path.join(UPLOAD_DIR, input.upload)).catch(() => null);
      if (!data) throw new TRPCError({ code: "NOT_FOUND", message: "The uploaded image is gone - drop it again." });

      const result = await withEdit(input.projectId, "replacing an image", async ({ files, sandbox }) => {
        const source = editableFiles(files);
        const refs = findImageReferences(source, imageSourceCandidates(input.src, `http://${new URL(getSandboxUrl(sandbox)).host}`));
        if (!refs.length) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "This image is not set by a fixed path in the source (it may come from data or CSS). Ask for the change in the chat instead.",
          });
        }
        const target = `public/uploads/${input.upload}`;
        if (sandbox.files.writeBinary) await sandbox.files.writeBinary(target, new Uint8Array(data));
        else throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This sandbox cannot store images." });

        let places = 0;
        for (const ref of refs) {
          const next = replaceImageReference(source[ref.file], ref.needle, `/uploads/${input.upload}`);
          await sandbox.files.write(ref.file, next);
          await recordLiveFile(input.projectId, ref.file, next);
          places += ref.count;
        }
        await prisma.activityEvent.create({
          data: { projectId: input.projectId, phase: "done", label: "Replaced an image", detail: `${places} place(s) in ${refs.map((r) => r.file).join(", ")}` },
        });
        return { places, files: refs.map((r) => r.file) };
      });
      verifyInBackground(input.projectId);
      return result;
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
