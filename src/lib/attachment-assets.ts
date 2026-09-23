import fs from "node:fs/promises";
import path from "node:path";

/**
 * Moves the images a user attached into the site being built.
 *
 * An attachment is uploaded to .uploads/ and served by Pixe itself, so the
 * prompt carries an absolute URL like http://localhost:3001/api/uploads/x.png.
 * The agent, sensibly, wrote `/uploads/x.png` into the generated site instead -
 * a path relative to the site it is building - and the image 404d, because
 * nothing had put the file there.
 *
 * Copying each attachment into the sandbox's public/uploads/ and rewriting the
 * prompt to the path it lands at makes both halves agree: whatever the model
 * copies out of the message is a path that actually resolves.
 */

const UPLOAD_DIR = path.join(process.cwd(), ".uploads");

/** Any URL pointing at Pixe's own upload route. */
const UPLOAD_URL = /https?:\/\/[^\s)"'<>]*?\/api\/uploads\/([A-Za-z0-9._-]+)/g;

/** Where an attachment is served from inside the generated site. */
const servedAt = (name: string) => `/uploads/${name}`;

interface SandboxFiles {
  write(filePath: string, content: string): Promise<unknown>;
  writeBinary?(filePath: string, content: Uint8Array): Promise<unknown>;
}

/**
 * Copies every attachment mentioned in `texts` into the sandbox and returns the
 * same texts with each URL rewritten to its in-site path.
 *
 * Names come out of a URL, so each one is checked against the same character
 * class the uploader generates before it is used as a path - a crafted message
 * must not be able to read something else off disk.
 */
export async function stageAttachments(
  sandbox: { files: SandboxFiles },
  texts: string[],
): Promise<{ texts: string[]; staged: string[] }> {
  const names = new Set<string>();
  for (const text of texts) {
    for (const [, name] of text.matchAll(UPLOAD_URL)) names.add(name);
  }
  if (!names.size) return { texts, staged: [] };

  const staged: string[] = [];

  for (const name of names) {
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) continue;
    try {
      const data = await fs.readFile(path.join(UPLOAD_DIR, name));
      const target = `public/uploads/${name}`;
      if (sandbox.files.writeBinary) {
        await sandbox.files.writeBinary(target, data);
      } else {
        // Binary through a string write would corrupt it; better to skip and
        // leave the absolute URL in place than to serve a broken file.
        continue;
      }
      staged.push(name);
    } catch (e) {
      console.warn(
        `[attachments] could not stage ${name}:`,
        (e as Error)?.message,
      );
    }
  }

  if (!staged.length) return { texts, staged };

  const rewritten = texts.map((text) =>
    text.replace(UPLOAD_URL, (whole, name: string) =>
      staged.includes(name) ? servedAt(name) : whole,
    ),
  );

  return { texts: rewritten, staged };
}

/** The note that tells the agent what those paths are and how to use them. */
export function attachmentNote(staged: string[]): string {
  if (!staged.length) return "";
  return [
    "The images the user attached have been saved into this site and are",
    "served from these paths. Use them exactly as written, in a plain <img>:",
    ...staged.map((name) => `- ${servedAt(name)}`),
    "Do not use next/image for them, and do not invent a different path.",
  ].join("\n");
}
