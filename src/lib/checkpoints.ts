import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { createTwoFilesPatch } from "diff";

import prisma from "./db";

/**
 * Recoverable snapshots of a project's files.
 *
 * An autonomous repair is only safe if the state before it can be put back.
 * The obvious place - the Fragment - only exists once a run finishes and holds
 * what the agent wrote, not what the workspace actually is; Project.liveFiles
 * is a single mutable copy. Neither can answer "what did this look like before
 * attempt 2" or "put back the last version that passed".
 *
 * So a checkpoint is a manifest (path -> sha256) in the database and the
 * contents as immutable, content-addressed blobs on disk. Identical files
 * across checkpoints - the whole shadcn library in every one - are stored
 * once, a row stays small, and nothing is ever overwritten in place.
 */

// Overridable so tests keep their blobs out of the real store.
const ROOT = process.env.PIXE_CHECKPOINT_DIR ?? path.join(process.cwd(), ".checkpoints");
const BLOBS = path.join(ROOT, "blobs");

/** Directories tracked by source and repair snapshots. */
const SNAPSHOT_DIRS = ["app", "components", "lib", "hooks", "types", "prisma", "tests", "content", "data", "src"];
const ROOT_FILES = [
  "package.json",
  "tsconfig.json",
  "next.config.ts",
  "next.config.js",
  "next.config.mjs",
  "postcss.config.mjs",
  "middleware.ts",
  "components.json",
  ".env.example",
  "README.md",
];
const TEXT_FILE = /\.(tsx?|jsx?|mjs|cjs|css|json|md|mdx|prisma|txt|svg|html|ya?ml|sql)$|^\.env\.example$/;
const EXCLUDED = /(^|\/)(node_modules|\.next|generated|migrations\/dev)(\/|$)|\.db(-journal)?$/;
const MAX_FILE_BYTES = 1_000_000;
const MAX_SNAPSHOT_BYTES = 25_000_000;
const MAX_ASSET_BYTES = 12_000_000;
const MAX_ASSETS_BYTES = 64_000_000;
const VERSION_ASSET = /^public\/.*\.(?:png|jpe?g|avif|gif|webp|ico|bmp|woff2?|ttf|otf|eot|mp[34]|webm|ogg|wav|pdf)$/i;
export const isVersionAsset = (file: string) => VERSION_ASSET.test(file);

/** Files a restore must never delete: removing them under a dev server wedges it (T2). */
const NEVER_DELETE = new Set(["app/layout.tsx", "app/page.tsx", "app/globals.css", "package.json", "tsconfig.json"]);

export type Manifest = Record<string, string>;

export interface SnapshotSandbox {
  files: {
    read(filePath: string): Promise<string>;
    write(filePath: string, content: string): Promise<unknown>;
    readBinary?(filePath: string, limit: number): Promise<Uint8Array>;
    writeBinary?(filePath: string, content: Uint8Array): Promise<unknown>;
    checkPath?(filePath: string): Promise<void>;
  };
  commands: {
    run(command: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  };
}

export const sha256 = (content: string) => createHash("sha256").update(content, "utf8").digest("hex");

/**
 * A workspace-relative path that is safe to hand to a write or a delete.
 *
 * Paths come from manifests, which come from the workspace - but a manifest is
 * data, and restore must not be the way a crafted path reaches the host.
 */
export function safeProjectPath(p: string): string | null {
  const clean = p.replace(/\\/g, "/").replace(/^\/?home\/user\//, "").replace(/^\/+/, "");
  if (!clean || clean.length > 300) return null;
  if (clean.split("/").some((seg) => seg === ".." || seg === "." || seg === "")) return null;
  if (!/^[\w@()[\].\-/ ]+$/.test(clean)) return null;
  return clean;
}

/**
 * Every source file in a workspace, as path -> content.
 *
 * Throws rather than return an empty snapshot when the workspace could not be
 * listed. An empty "before" would make every file look created by the repair
 * that followed - and a rollback deletes what a repair created. Seen when the
 * machine could not start processes: the listing came back empty and a
 * restore rewrote every file in the project.
 */
export async function readWorkspaceFiles(sandbox: SnapshotSandbox): Promise<Record<string, string>> {
  let listing: string;
  try {
    const r = await sandbox.commands.run(
      `cd /home/user && (find ${SNAPSHOT_DIRS.join(" ")} -type f 2>/dev/null; ls -1 ${ROOT_FILES.join(" ")} 2>/dev/null); true`,
    );
    listing = r.stdout;
  } catch (e) {
    throw new Error(`Could not list the workspace to snapshot it: ${(e as Error)?.message ?? e}`);
  }
  // Every project has at least a package.json; nothing at all means the listing failed.
  if (!listing.trim()) throw new Error("Could not list the workspace to snapshot it: the listing was empty");

  const out: Record<string, string> = {};
  let total = 0;
  const paths = [...new Set(listing.split("\n").map((l) => l.trim()).filter(Boolean))].sort();
  for (const raw of paths) {
    const p = safeProjectPath(raw);
    if (!p || EXCLUDED.test(p) || !TEXT_FILE.test(p.split("/").pop() ?? "")) continue;
    try {
      const content = await sandbox.files.read(p);
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > MAX_FILE_BYTES) continue;
      total += bytes;
      if (total > MAX_SNAPSHOT_BYTES) throw new Error("workspace is too large to snapshot");
      out[p] = content;
    } catch (e) {
      if ((e as Error).message.includes("too large")) throw e;
      // Vanished between list and read; not part of the snapshot.
    }
  }
  return out;
}

export function manifestOf(files: Record<string, string>): Manifest {
  return Object.fromEntries(Object.entries(files).map(([p, c]) => [p, sha256(c)]));
}

export async function readVersionFiles(sandbox: SnapshotSandbox): Promise<{ files: Record<string, string>; assets: boolean }> {
  const files = await readWorkspaceFiles(sandbox);
  const result = await sandbox.commands.run("cd /home/user && if [ -d public ]; then find public -type f; fi").catch(() => null);
  let bytes = 0;
  let assets = result?.exitCode === 0;
  for (const raw of result?.stdout.split("\n") ?? []) {
    const file = safeProjectPath(raw.trim());
    if (!file?.startsWith("public/") || (!isVersionAsset(file) && !/\.(svg|css|json|txt|webmanifest)$/i.test(file))) continue;
    try {
      if (isVersionAsset(file)) {
        if (!sandbox.files.readBinary) { assets = false; continue; }
        const snapshot = await sandbox.files.readBinary(file, MAX_ASSET_BYTES);
        if (bytes + snapshot.byteLength > MAX_ASSETS_BYTES) { assets = false; continue; }
        files[file] = Buffer.from(snapshot).toString("base64");
        bytes += snapshot.byteLength;
      } else {
        const content = await sandbox.files.read(file);
        const size = Buffer.byteLength(content, "utf8");
        if (size > MAX_FILE_BYTES || bytes + size > MAX_ASSETS_BYTES) { assets = false; continue; }
        files[file] = content;
        bytes += size;
      }
    } catch { assets = false; }
  }
  for (const lock of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]) {
    const content = await sandbox.files.read(lock).catch(() => null);
    if (content && Buffer.byteLength(content, "utf8") <= MAX_FILE_BYTES) files[lock] = content;
  }
  return { files, assets };
}

async function writeBlob(hash: string, content: string): Promise<void> {
  const file = path.join(BLOBS, hash.slice(0, 2), hash);
  try {
    await fs.access(file);
    return; // Content-addressed: already stored, and never rewritten.
  } catch {
    // Not stored yet.
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, file).catch(async (e) => {
    // Another writer stored the same content first.
    await fs.rm(tmp, { force: true });
    if ((e as NodeJS.ErrnoException).code !== "EEXIST" && (e as NodeJS.ErrnoException).code !== "EPERM") throw e;
  });
}

export async function readBlob(hash: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error(`Not a blob id: ${hash}`);
  const content = await fs.readFile(path.join(BLOBS, hash.slice(0, 2), hash), "utf8");
  // Immutable means verifiable: a blob that no longer matches its name is corrupt.
  if (sha256(content) !== hash) throw new Error(`Checkpoint blob ${hash.slice(0, 12)} is corrupt`);
  return content;
}

export interface CheckpointInput {
  projectId: string;
  kind: string;
  label: string;
  files: Record<string, string>;
  generation: number;
  runId?: string | null;
  version?: VersionMetadata;
}

export interface VersionMetadata { assets: boolean; restoredFrom?: string; request?: string; operatorJobId?: string }

export const WEBSITE_VERSION_KINDS = ["version", "known-good", "build"];

/** Save the workspace at the generation the caller owns. */
export async function saveWebsiteVersion(input: Omit<CheckpointInput, "files" | "version"> & {
  sandbox: SnapshotSandbox;
  request?: string;
  restoredFrom?: string;
  operatorJobId?: string;
  isCancelled?: () => boolean;
}) {
  const isCurrent = async () => !input.isCancelled?.() && await currentGeneration(input.projectId) === input.generation;
  if (!await isCurrent()) return null;
  const { files, assets } = await readVersionFiles(input.sandbox);
  if (!Object.keys(files).length || !await isCurrent()) return null;
  return createCheckpoint({
    ...input,
    files,
    version: { assets, restoredFrom: input.restoredFrom, request: input.request?.slice(0, 600), operatorJobId: input.operatorJobId },
  });
}

export async function createCheckpoint(input: CheckpointInput) {
  const manifest = manifestOf(input.files);
  for (const [p, hash] of Object.entries(manifest)) await writeBlob(hash, input.files[p]);
  return prisma.checkpoint.create({
    data: {
      projectId: input.projectId,
      kind: input.kind,
      label: input.label.slice(0, 200),
      manifest: JSON.stringify(input.version ? { files: manifest, version: input.version } : manifest),
      fileCount: Object.keys(manifest).length,
      bytes: Object.values(input.files).reduce((n, c) => n + Buffer.byteLength(c, "utf8"), 0),
      generation: input.generation,
      runId: input.runId ?? null,
    },
  });
}

export function parseManifest(raw: string): Manifest {
  try {
    const decoded = JSON.parse(raw) as unknown;
    const parsed = decoded && typeof decoded === "object" && "version" in decoded && "files" in decoded ? decoded.files : decoded;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Manifest = {};
    for (const [p, h] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof h === "string" && /^[a-f0-9]{64}$/.test(h) && safeProjectPath(p)) out[p] = h;
    }
    return out;
  } catch {
    return {};
  }
}

export function checkpointVersionMetadata(raw: string): VersionMetadata | null {
  try {
    const data = JSON.parse(raw)?.version as Partial<VersionMetadata> | undefined;
    return typeof data?.assets === "boolean" ? data as VersionMetadata : null;
  } catch { return null; }
}

/** A checkpoint's files, verified against their hashes. Scoped to the project it belongs to. */
export async function loadCheckpoint(id: string, projectId: string) {
  const row = await prisma.checkpoint.findFirst({ where: { id, projectId } });
  if (!row) return null;
  const manifest = parseManifest(row.manifest);
  const files: Record<string, string> = {};
  for (const [p, h] of Object.entries(manifest)) files[p] = await readBlob(h);
  return { row, manifest, files };
}

export interface ManifestDiff {
  added: string[];
  removed: string[];
  modified: string[];
  unchanged: number;
}

/** What changed from `from` to `to`. */
export function diffManifests(from: Manifest, to: Manifest): ManifestDiff {
  const added = Object.keys(to).filter((p) => !(p in from)).sort();
  const removed = Object.keys(from).filter((p) => !(p in to)).sort();
  const modified = Object.keys(to).filter((p) => p in from && from[p] !== to[p]).sort();
  const unchanged = Object.keys(to).filter((p) => p in from && from[p] === to[p]).length;
  return { added, removed, modified, unchanged };
}

/** A unified diff of one file, for the history view. */
export function unifiedDiff(file: string, before: string | null, after: string | null): string {
  return createTwoFilesPatch(
    before === null ? "/dev/null" : `a/${file}`,
    after === null ? "/dev/null" : `b/${file}`,
    before ?? "",
    after ?? "",
    "",
    "",
    { context: 3 },
  );
}

export interface RestorePlan {
  /** Paths to write, with the hash of the content to write. */
  writes: { path: string; hash: string }[];
  deletes: string[];
  /** Paths left alone because they were not ours to change. */
  kept: string[];
  /** Why the restore must not proceed, when it must not. */
  conflicts: string[];
}

/**
 * Undo one repair attempt, touching only what it touched.
 *
 * `touched` are the files the attempt wrote; `afterAttempt` their hashes as it
 * left them; `current` what is on disk now. If any touched file has changed
 * since the attempt finished, something else has written to it - another run,
 * or the user - and putting the old version back would destroy that work, so
 * the plan reports a conflict instead of a write. Files the attempt did not
 * touch are never in the plan at all.
 */
export function planRollback(args: {
  before: Manifest;
  touched: string[];
  afterAttempt: Record<string, string | null>;
  current: Manifest;
}): RestorePlan {
  const plan: RestorePlan = { writes: [], deletes: [], kept: [], conflicts: [] };
  for (const raw of [...new Set(args.touched)]) {
    const p = safeProjectPath(raw);
    if (!p) {
      plan.conflicts.push(`${raw}: not a safe project path`);
      continue;
    }
    const expected = args.afterAttempt[p] ?? null;
    const now = args.current[p] ?? null;
    if (expected !== now) {
      plan.conflicts.push(`${p} changed after the repair attempt wrote it`);
      continue;
    }
    const original = args.before[p];
    if (original) {
      if (original !== now) plan.writes.push({ path: p, hash: original });
    } else if (now !== null) {
      // Created by the attempt: removing it restores the previous state.
      if (NEVER_DELETE.has(p)) plan.kept.push(p);
      else plan.deletes.push(p);
    }
  }
  return plan;
}

/**
 * Put a whole checkpoint back, without deleting what was never Pixe's.
 *
 * Every file in the checkpoint that differs is written back. A file that
 * exists now but not in the checkpoint is deleted only if Pixe wrote it
 * (`pixeOwned`) - anything else may be the user's own addition, and is kept
 * and reported.
 */
export function planRestore(args: { target: Manifest; current: Manifest; pixeOwned: Set<string> }): RestorePlan {
  const plan: RestorePlan = { writes: [], deletes: [], kept: [], conflicts: [] };
  for (const [p, hash] of Object.entries(args.target)) {
    if (args.current[p] !== hash) plan.writes.push({ path: p, hash });
  }
  for (const p of Object.keys(args.current)) {
    if (p in args.target) continue;
    if (args.pixeOwned.has(p) && !NEVER_DELETE.has(p)) plan.deletes.push(p);
    else plan.kept.push(p);
  }
  plan.writes.sort((a, b) => a.path.localeCompare(b.path));
  plan.deletes.sort();
  return plan;
}

/**
 * Carries out a plan.
 *
 * Writes go first and deletes last, so there is never a moment when a page
 * has lost a file it imports before the file that replaces the import lands.
 */
export async function applyPlan(
  sandbox: SnapshotSandbox,
  plan: RestorePlan,
): Promise<{ written: Record<string, string>; deleted: string[] }> {
  if (plan.conflicts.length) throw new Error(`Refusing to restore: ${plan.conflicts.join("; ")}`);
  const written: Record<string, string> = {};
  for (const w of plan.writes) {
    const p = safeProjectPath(w.path);
    if (!p) throw new Error(`Refusing to write ${w.path}`);
    const content = await readBlob(w.hash);
    if (isVersionAsset(p) && !sandbox.files.writeBinary) throw new Error(`The workspace cannot restore the asset ${p}.`);
    await sandbox.files.checkPath?.(p);
    written[p] = content;
  }
  const deletes = plan.deletes.map(safeProjectPath).filter((p): p is string => p !== null && !NEVER_DELETE.has(p));
  for (const p of deletes) await sandbox.files.checkPath?.(p);
  // Validate the complete set before writing any file.
  for (const [p, content] of Object.entries(written)) {
    if (isVersionAsset(p) && sandbox.files.writeBinary) await sandbox.files.writeBinary(p, Buffer.from(content, "base64"));
    else await sandbox.files.write(p, content);
  }
  const deleted: string[] = [];
  for (const p of deletes) {
    // Quoted and already validated to a plain relative path.
    await sandbox.commands.run(`cd /home/user && rm -f -- '${p.replace(/'/g, "")}'`);
    deleted.push(p);
  }
  return { written, deleted };
}

/** Bumps and returns a project's workspace generation. */
export async function nextGeneration(projectId: string): Promise<number> {
  const p = await prisma.project.update({
    where: { id: projectId },
    data: { generation: { increment: 1 } },
    select: { generation: true },
  });
  return p.generation;
}

export async function currentGeneration(projectId: string): Promise<number> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { generation: true } });
  return p?.generation ?? 0;
}

/**
 * Keep Project.liveFiles in step with a restore.
 *
 * The next run starts by resetting app/ to the template and writing liveFiles
 * back - so a restore that changed the disk but not this record would be
 * silently undone by the next message.
 */
export async function syncLiveFilesAfterRestore(
  projectId: string,
  written: Record<string, string>,
  deleted: string[],
): Promise<void> {
  const row = await prisma.project.findUnique({ where: { id: projectId }, select: { liveFiles: true } });
  let live: Record<string, string> = {};
  try {
    live = row?.liveFiles ? (JSON.parse(row.liveFiles) as Record<string, string>) : {};
  } catch {
    live = {};
  }
  for (const [p, c] of Object.entries(written)) {
    // app/ is reset on every run, so anything there must be in the record.
    if (!isVersionAsset(p) && (p in live || p.startsWith("app/") || p.startsWith("prisma/") || p === ".env.example")) live[p] = c;
  }
  for (const p of deleted) delete live[p];
  await prisma.project.update({ where: { id: projectId }, data: { liveFiles: JSON.stringify(live) } });
}
