import fs from "node:fs/promises";
import path from "node:path";

import { connectSandbox, ensurePreviewServer, getSandboxUrl, restoreProjectFiles, workspaceIsSeeded } from "@/inngest/sandbox";

import { createCheckpoint, isVersionAsset, loadCheckpoint, readVersionFiles, saveWebsiteVersion, WEBSITE_VERSION_KINDS } from "./checkpoints";
import prisma from "./db";
import { JobError } from "./jobs";
import { restoreCheckpoint } from "./restore";
import { markRunActive, markRunFinished, recordLiveFile } from "./run-context";
import { finishRun, startRun } from "./run-records";
import {
  applyMatches,
  editableFiles,
  encodeReplacement,
  findImageReferences,
  findText,
  imageSourceCandidates,
  pickMatch,
  replaceImageReference,
} from "./source-edit";

/**
 * The changes made without a build - text and image edits on the preview,
 * Undo, a restore, bringing a preview back - as the worker runs them. The
 * web server queues them (src/modules/edits, src/modules/quality) and waits for
 * the answer, so every write to a workspace happens in one process, one job at
 * a time per project. Each edit is checkpointed first.
 */

const UPLOAD_DIR = path.join(process.cwd(), ".uploads");

async function withEdit<T>(
  projectId: string,
  label: string,
  request: string,
  fn: (ctx: { files: Record<string, string>; sandbox: Awaited<ReturnType<typeof connectSandbox>> }) => Promise<T>,
) {
  markRunActive(projectId);
  let runId: string | null = null;
  try {
    const started = await startRun(projectId, "edit");
    runId = started.runId;
    const sandbox = await connectSandbox(`local:${projectId}`, projectId);
    const { files, assets } = await readVersionFiles(sandbox);
    const before = await createCheckpoint({ projectId, kind: "pre-edit", label: `Before ${label}`, files, generation: started.generation, runId, version: { assets } });
    const result = await fn({ files, sandbox });
    await saveWebsiteVersion({ projectId, kind: "version", label: "Edited the website", request, generation: started.generation, runId, sandbox });
    await finishRun(runId, "completed");
    return { ...result, undoCheckpointId: before.id };
  } catch (e) {
    await finishRun(runId, "failed", (e as Error).message);
    throw e;
  } finally {
    markRunFinished(projectId);
  }
}

export interface ReplaceTextInput {
  projectId: string;
  route: string;
  before: string;
  after: string;
  className: string | null;
  landmarks: string[];
}

export async function replaceTextOp(input: ReplaceTextInput) {
  const after = input.after.replace(/\s+/g, " ").trim();
  return withEdit(input.projectId, "editing text", `Replace “${input.before}” with “${after}” on ${input.route}.`, async ({ files, sandbox }) => {
    const source = editableFiles(files);
    const picked = pickMatch(findText(source, input.before), source, { className: input.className, landmarks: input.landmarks });
    if ("error" in picked) throw new JobError(picked.error, "PRECONDITION_FAILED");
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
}

export async function replaceImageOp(input: { projectId: string; src: string; upload: string }) {
  const data = await fs.readFile(path.join(UPLOAD_DIR, input.upload)).catch(() => null);
  if (!data) throw new JobError("The uploaded image is gone - drop it again.", "NOT_FOUND");
  return withEdit(input.projectId, "replacing an image", "Replace an image from the website preview.", async ({ files, sandbox }) => {
    const source = editableFiles(files);
    const refs = findImageReferences(source, imageSourceCandidates(input.src, `http://${new URL(getSandboxUrl(sandbox)).host}`));
    if (!refs.length) {
      throw new JobError(
        "This image is not set by a fixed path in the source (it may come from data or CSS). Ask for the change in the chat instead.",
        "PRECONDITION_FAILED",
      );
    }
    if (!sandbox.files.writeBinary) throw new JobError("This sandbox cannot store images.", "PRECONDITION_FAILED");
    await sandbox.files.writeBinary(`public/uploads/${input.upload}`, new Uint8Array(data));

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
}

/** Put back the version from just before the run that wrote a reply. */
export async function undoOp(input: { projectId: string; messageId: string }) {
  const message = await prisma.message.findFirst({
    where: { id: input.messageId, projectId: input.projectId, role: "ASSISTANT", type: { in: ["RESULT", "PARTIAL"] } },
    select: { createdAt: true },
  });
  if (!message) throw new JobError("That reply was not found.", "NOT_FOUND");
  // The snapshot its run took before writing anything - the newest one older than the reply.
  const before = await prisma.checkpoint.findFirst({
    where: { projectId: input.projectId, kind: "pre-run", createdAt: { lt: message.createdAt } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!before) throw new JobError("There is no saved version from before this change to go back to.", "PRECONDITION_FAILED");

  const result = await restoreCheckpoint(input.projectId, before.id, "Undid a change");
  if (!result) throw new JobError("The saved version could not be read.", "NOT_FOUND");
  await prisma.message.create({
    data: {
      projectId: input.projectId,
      role: "ASSISTANT",
      type: "RESULT",
      content: `Undone - the site is back to how it was before that change (${result.written.length} file(s) restored${result.deleted.length ? `, ${result.deleted.length} removed` : ""}). Use History to redo it.`,
    },
  });
  return { written: result.written.length, deleted: result.deleted.length, undoCheckpointId: result.undoCheckpointId };
}

export async function restoreOp(input: { projectId: string; checkpointId: string }) {
  if (!await workspaceIsSeeded(input.projectId) && await prisma.checkpoint.findFirst({
    where: { id: input.checkpointId, projectId: input.projectId }, select: { id: true },
  })) {
    await restorePreviewOp({ projectId: input.projectId });
  }
  const result = await restoreCheckpoint(input.projectId, input.checkpointId);
  if (!result) throw new JobError("Checkpoint not found", "NOT_FOUND");
  return { written: result.written, deleted: result.deleted, kept: result.kept, undoCheckpointId: result.undoCheckpointId, generation: result.generation };
}

/**
 * Put an old project's site back in the preview: a workspace that was never
 * built in, or was cleaned up, gets the newest finished files written back;
 * one that is there but whose server died gets its server back.
 */
export async function restorePreviewOp(input: { projectId: string }) {
  if (await workspaceIsSeeded(input.projectId)) {
    const url = await ensurePreviewServer(input.projectId);
    if (url) return { restored: false, sandboxUrl: url };
  }
  const saved = await prisma.checkpoint.findFirst({
    where: { projectId: input.projectId, kind: { in: WEBSITE_VERSION_KINDS } },
    orderBy: [{ generation: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  if (saved) {
    const version = await loadCheckpoint(saved.id, input.projectId);
    if (version && Object.keys(version.files).length) {
      const files: Record<string, string> = {};
      const assets: Record<string, Uint8Array> = {};
      for (const [file, content] of Object.entries(version.files)) {
        if (isVersionAsset(file)) assets[file] = Buffer.from(content, "base64");
        else files[file] = content;
      }
      const sandboxUrl = await restoreProjectFiles(input.projectId, files, assets);
      return { restored: Boolean(sandboxUrl), sandboxUrl };
    }
  }
  const latest = await prisma.fragment.findFirst({
    where: { message: { projectId: input.projectId } },
    orderBy: { createdAt: "desc" },
    select: { files: true },
  });
  const files = (latest?.files ?? {}) as Record<string, string>;
  if (!Object.keys(files).length) return { restored: false, sandboxUrl: null };
  const sandboxUrl = await restoreProjectFiles(input.projectId, files);
  return { restored: Boolean(sandboxUrl), sandboxUrl };
}
