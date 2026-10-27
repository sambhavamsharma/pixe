import { createHash } from "node:crypto";

import { collectProjectFiles, projectSlug, type ArchiveInput } from "./project-archive";

/**
 * Deploying a generated site to the user's own Vercel account.
 *
 * Vercel rather than Netlify, and not both: Vercel's API accepts a source
 * tree and runs the Next.js build itself, which is exactly what a generated
 * project is. Netlify's zip endpoint expects an already-built static site -
 * deploying Next.js there means connecting a Git repository and letting
 * Netlify build from it, which is a different feature (and one repo mode
 * already gets closer to). Nothing here is Vercel-specific enough to make
 * adding Netlify later awkward.
 *
 * The token is the user's own personal access token, read from Settings and
 * never logged, never returned to the client, and never put in a URL.
 */

const API = "https://api.vercel.com";
const DEPLOY_TIMEOUT_MS = 60_000;

/** Files Vercel must never receive, whatever happens to be in the workspace. */
const NEVER_UPLOAD = /(^|\/)(\.env($|\.)|node_modules\/|\.next\/|\.git\/)/;

/**
 * Whether a collected file may be uploaded.
 *
 * Exported so the exclusions are testable on their own: publishing a .env to
 * a public URL is the one mistake here that cannot be taken back.
 */
export function shouldUpload(relPath: string): boolean {
  return !NEVER_UPLOAD.test(relPath);
}

export interface DeployResult {
  url: string;
  inspectorUrl?: string;
  /** "READY" only after Vercel finishes building; usually "QUEUED"/"BUILDING". */
  state: string;
}

export class DeployError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "DeployError";
  }
}

interface UploadFile {
  file: string;
  sha: string;
  size: number;
  data: Buffer;
}

function toBuffer(content: Buffer | string): Buffer {
  return typeof content === "string" ? Buffer.from(content, "utf8") : content;
}

/**
 * Vercel identifies uploads by the SHA1 of their contents, so a file already
 * on their side is not sent again.
 */
function sha1(data: Buffer): string {
  return createHash("sha1").update(data).digest("hex");
}

async function vercelFetch(
  path: string,
  token: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEPLOY_TIMEOUT_MS);
  try {
    return await fetch(`${API}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/** The message Vercel gives for a failure, or a usable fallback. */
async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string } };
    return body.error?.message ?? body.error?.code ?? `Vercel returned ${res.status}`;
  } catch {
    return `Vercel returned ${res.status}`;
  }
}

/**
 * Confirms a token works and says which account it belongs to, so the user
 * finds out before a deploy rather than during one.
 */
export async function checkVercelToken(token: string): Promise<{ user: string }> {
  const res = await vercelFetch("/v2/user", token, { timeoutMs: 15_000 });
  if (!res.ok) {
    throw new DeployError(
      res.status === 403 ? "That Vercel token was rejected." : await errorMessage(res),
      res.status,
    );
  }
  const body = (await res.json()) as { user?: { username?: string; email?: string } };
  return { user: body.user?.username ?? body.user?.email ?? "your account" };
}

/** Uploads one file and returns once Vercel has it. */
async function uploadFile(token: string, file: UploadFile): Promise<void> {
  const res = await vercelFetch("/v2/files", token, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "x-vercel-digest": file.sha,
      "Content-Length": String(file.size),
    },
    body: new Uint8Array(file.data),
  });
  // 200 means stored; 409 means it was already there, which is equally fine.
  if (!res.ok && res.status !== 409) {
    throw new DeployError(`Could not upload ${file.file}: ${await errorMessage(res)}`, res.status);
  }
}

export async function deployToVercel(args: {
  token: string;
  projectName: string;
  archive: ArchiveInput;
}): Promise<DeployResult> {
  const collected = await collectProjectFiles(args.archive);

  const files: UploadFile[] = [];
  for (const [rel, content] of collected) {
    if (!shouldUpload(rel)) continue;
    const data = toBuffer(content);
    files.push({ file: rel, sha: sha1(data), size: data.byteLength, data });
  }
  if (!files.length) {
    throw new DeployError("There is nothing built to deploy yet.");
  }

  // Sequential on purpose: a generated site is tens of files, and firing them
  // all at once is the reliable way to get rate-limited by Vercel.
  for (const file of files) {
    await uploadFile(args.token, file);
  }

  const name = projectSlug(args.projectName);
  const res = await vercelFetch("/v13/deployments", args.token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      files: files.map((f) => ({ file: f.file, sha: f.sha, size: f.size })),
      projectSettings: { framework: "nextjs" },
      target: "production",
    }),
  });

  if (!res.ok) {
    throw new DeployError(await errorMessage(res), res.status);
  }

  const body = (await res.json()) as {
    url?: string;
    readyState?: string;
    status?: string;
    inspectorUrl?: string;
  };
  if (!body.url) {
    throw new DeployError("Vercel accepted the deploy but did not return a URL.");
  }

  return {
    url: `https://${body.url}`,
    inspectorUrl: body.inspectorUrl,
    state: body.readyState ?? body.status ?? "QUEUED",
  };
}
