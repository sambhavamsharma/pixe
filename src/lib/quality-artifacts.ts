import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Screenshots taken as verification evidence.
 *
 * Kept in .quality/ at the project root - not public/, which is a build-time
 * snapshot - and served by /api/quality/[name] only to the owner of a project
 * whose report names the file, the same pattern as .critiques/.
 */

const DIR = path.join(process.cwd(), ".quality");

/** Generated names only: a UUID and .png, so the shape rules out traversal. */
export const QUALITY_ARTIFACT_NAME = /^[0-9a-f-]{36}\.png$/;

export async function saveQualityScreenshot(png: Buffer): Promise<string | null> {
  try {
    await fs.mkdir(DIR, { recursive: true });
    const name = `${randomUUID()}.png`;
    await fs.writeFile(path.join(DIR, name), png);
    return name;
  } catch (e) {
    console.warn("[quality] could not save a screenshot:", (e as Error)?.message);
    return null;
  }
}

export async function readQualityScreenshot(name: string): Promise<Buffer> {
  if (!QUALITY_ARTIFACT_NAME.test(name)) throw new Error("not an artifact name");
  return fs.readFile(path.join(DIR, name));
}
