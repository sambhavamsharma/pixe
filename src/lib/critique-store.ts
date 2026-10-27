import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import prisma from "@/lib/db";
import type { CritiqueIssue } from "@/lib/visual-critique/vision-client";

/**
 * Keeps what the Visual Critique Loop saw and said.
 *
 * Screenshots go to .critiques/ on disk rather than into the database: they
 * are full-page PNGs, and a base64 column would grow the SQLite file by
 * megabytes per build for data that is only ever read back as an image. The
 * same reasoning and the same shape as .uploads/ (src/app/api/uploads), which
 * already serves runtime-written images through a route rather than public/.
 *
 * Every function here swallows its own failures. A build must never fail
 * because its audit trail could not be written.
 */

const CRITIQUE_DIR = path.join(process.cwd(), ".critiques");

export type RoundOutcome = "pending" | "approved" | "applied" | "reverted" | "failed";

/** Writes a screenshot and returns its filename, or null if it could not be stored. */
export async function saveCritiqueScreenshot(png: Buffer): Promise<string | null> {
  const name = `${randomUUID()}.png`;
  try {
    await fs.mkdir(CRITIQUE_DIR, { recursive: true });
    await fs.writeFile(path.join(CRITIQUE_DIR, name), png);
    return name;
  } catch (e) {
    console.warn("[critique-store] could not save a screenshot:", (e as Error)?.message);
    return null;
  }
}

/** Reads a stored screenshot back. The caller has already validated the name. */
export function readCritiqueScreenshot(name: string): Promise<Buffer> {
  return fs.readFile(path.join(CRITIQUE_DIR, name));
}

/**
 * Records a round as soon as the critique comes back, before the fixes are
 * attempted - so the evidence survives even when the refinement step throws.
 * Returns the row id, or null when nothing could be recorded.
 */
export async function recordCritiqueRound(args: {
  projectId: string;
  round: number;
  screenshot: Buffer | null;
  verdict: string;
  issues: CritiqueIssue[];
}): Promise<string | null> {
  const screenshot = args.screenshot ? await saveCritiqueScreenshot(args.screenshot) : null;

  try {
    const row = await prisma.critiqueRound.create({
      data: {
        projectId: args.projectId,
        round: args.round,
        screenshot,
        verdict: args.verdict,
        issues: JSON.stringify(args.issues),
      },
      select: { id: true },
    });
    return row.id;
  } catch (e) {
    /*
     * The file is written before the row, so a failed insert leaves a PNG in
     * .critiques/ that nothing references and nothing will ever clean up -
     * clearCritiqueRounds only deletes files named by a row. Observed while
     * probing this, with the insert failing for an unrelated reason.
     */
    if (screenshot) {
      await fs.rm(path.join(CRITIQUE_DIR, screenshot), { force: true }).catch(() => {});
    }
    console.warn("[critique-store] could not record a round:", (e as Error)?.message);
    return null;
  }
}

export async function markRoundOutcome(id: string, outcome: RoundOutcome): Promise<void> {
  try {
    await prisma.critiqueRound.update({ where: { id }, data: { outcome } });
  } catch {
    // The round is still recorded; only its outcome is missing.
  }
}

/**
 * Clears a project's previous rounds.
 *
 * Called at the start of a review so the panel shows this build's rounds
 * rather than an ever-growing history - the interesting comparison is between
 * rounds of one review, not across every build a project has ever had. The
 * image files go too, or .critiques/ would grow without bound.
 */
export async function clearCritiqueRounds(projectId: string): Promise<void> {
  try {
    const previous = await prisma.critiqueRound.findMany({
      where: { projectId },
      select: { screenshot: true },
    });
    await prisma.critiqueRound.deleteMany({ where: { projectId } });

    for (const row of previous) {
      if (!row.screenshot) continue;
      await fs
        .rm(path.join(CRITIQUE_DIR, row.screenshot), { force: true })
        .catch(() => {});
    }
  } catch (e) {
    console.warn("[critique-store] could not clear old rounds:", (e as Error)?.message);
  }
}
