import fs from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";

import JSZip from "jszip";

/**
 * A generated site as a download: a project that installs and runs on its own.
 *
 * The files the agent wrote are only the top layer - app/page.tsx means
 * nothing without the Next.js project under it - so the archive is the starter
 * project the sandbox was built from, the project's own files over it, the
 * photos and uploads it refers to, and a package.json that includes whatever
 * the agent installed.
 */

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".turbo", ".vercel"]);
// Never ship a secret that happens to be lying around - but do ship the
// placeholder file that says which variables to set.
const SKIP_FILE = /^\.env(?!\.example$)/;
const CODE_FILE = /\.(tsx?|jsx?|mjs|cjs)$/;

/*
 * Paths that are never part of an export wherever they come from: real env
 * files, local SQLite databases (the preview's data, possibly with test
 * accounts in it), the generated Prisma client (rebuilt by postinstall for the
 * machine it is installed on), and Pixe's own workspace bookkeeping.
 */
export const NEVER_EXPORT =
  /(^|\/)(\.env(?!\.example$)[^/]*|[^/]*\.db(-journal)?|dev-server\.log|\.pixe-built|tsconfig\.tsbuildinfo)$|^lib\/generated\/|^instrumentation-client\.ts$/;

/** Files under `dir`, as paths relative to it with forward slashes. */
async function walk(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...(await walk(path.join(dir, entry.name), `${prefix}${entry.name}/`)));
    } else if (entry.isFile() && !SKIP_FILE.test(entry.name)) {
      out.push(`${prefix}${entry.name}`);
    }
  }
  return out;
}

const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

/**
 * Packages the code imports that package.json does not list - the ones the
 * agent installed with the terminal tool, which are not in any file it wrote.
 */
export function missingDependencies(
  files: Record<string, string>,
  pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> },
): string[] {
  const declared = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  const found = new Set<string>();
  const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g;

  for (const [file, content] of Object.entries(files)) {
    if (!CODE_FILE.test(file)) continue;
    for (const match of content.matchAll(specifier)) {
      const spec = match[1];
      if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("@/")) continue;
      if (NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(spec.split("/")[0])) continue;
      const root = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      if (root && !declared.has(root)) found.add(root);
    }
  }
  return [...found].sort();
}

/** Paths under public/ the code points at, e.g. "/assets/1a2b3c4d/hero.webp". */
export function referencedPublicFiles(files: Record<string, string>): string[] {
  const found = new Set<string>();
  const re = /["'`(]\/((?:assets|uploads)\/[\w./-]+?\.(?:webp|png|jpe?g|gif|svg|avif|mp4|webm))/gi;
  for (const content of Object.values(files)) {
    for (const match of content.matchAll(re)) {
      if (!match[1].includes("..")) found.add(match[1]);
    }
  }
  return [...found];
}

export interface ArchiveInput {
  name: string;
  /** Every file written for the project, newest content. */
  files: Record<string, string>;
  /** The starter project, when it is on this machine (local sandbox). */
  templateDir: string | null;
  /** The shared workspace the preview is served from - for photos and uploads always. */
  workspaceDir: string | null;
  /**
   * Whether the workspace currently holds this project. Then what is on disk
   * there is exactly what the preview runs - code changed after it was first
   * written, and a package.json with anything the agent installed - and the
   * archive is built from it.
   */
  ownsWorkspace: boolean;
  /** Credit lines owed for openly licensed photos. */
  credits: string[];
  /**
   * The verification state of what is being exported, written into the
   * archive as VERIFICATION.md so nobody receiving it mistakes an unverified
   * build for a checked one.
   */
  verification?: {
    outcome: string;
    completedAt: string;
    stale: boolean;
    passed: number;
    failed: number;
    skipped: number;
    errored: number;
    blocking: string[];
    warnings: string[];
  } | null;
}

/** Rows for the README's environment table, read from .env.example's comments. */
function envRows(example: string): string[] {
  const rows: string[] = [];
  let comment = "";
  for (const line of example.split(/\r?\n/)) {
    if (line.startsWith("#")) {
      comment = line.replace(/^#\s*/, "");
      continue;
    }
    const m = /^([A-Z][A-Z0-9_]*)=/.exec(line);
    if (m) rows.push(`| \`${m[1]}\` | ${comment.replace(/\|/g, "/") || "-"} |`);
    comment = "";
  }
  return rows;
}

function readme(input: ArchiveInput, files: Map<string, Buffer | string>): string {
  const fullstack = files.has("prisma/schema.prisma");
  const example = files.get(".env.example");
  const rows = example ? envRows(example.toString()) : [];
  const hasTests = files.has("tests/api.test.mjs");
  const run = fullstack
    ? [
        "## Requirements",
        "",
        "Node.js 20 or newer, and npm. No external services or accounts are needed to run it locally.",
        "",
        "## Set up",
        "",
        "```bash",
        "npm install              # also generates the database client",
        "cp .env.example .env     # then fill in the values below",
        "npx prisma db push       # creates the SQLite database",
        "npm run dev              # http://localhost:3000",
        "```",
        "",
        ...(rows.length ? ["## Environment", "", "| Variable | What it is |", "| --- | --- |", ...rows, ""] : []),
        ...(hasTests
          ? [
              "## Test",
              "",
              "With the app running (`npm run dev`, or `npm run build && npm start`), in another terminal:",
              "",
              "```bash",
              "npm test                 # runs tests/ against http://localhost:3000; set BASE_URL to change it",
              "```",
              "",
            ]
          : []),
        "## Build for production",
        "",
        "```bash",
        "npm run build",
        "npm start",
        "```",
        "",
        "Production notes: the database is a SQLite file (prisma/dev.db by default). On a host with an",
        "ephemeral filesystem, point `DATABASE_URL` at a persistent volume or switch the Prisma datasource",
        "to Postgres. Set every secret in `.env.example` to a real, long random value; session cookies",
        "are only sent over HTTPS in production.",
      ]
    : ["## Run it", "", "```bash", "npm install", "npm run dev", "```", "", "Then open http://localhost:3000."];
  return [
    `# ${input.name}`,
    "",
    "Built with Pixe.",
    "",
    ...run,
    ...(input.verification ? ["", "See VERIFICATION.md for what was checked before this export."] : []),
    ...(input.credits.length ? ["", "## Photo credits", "", ...input.credits.map((c) => `- ${c}`)] : []),
    "",
  ].join("\n");
}

function verificationNote(v: NonNullable<ArchiveInput["verification"]>): string {
  const label: Record<string, string> = {
    verified: "Verified - every required check ran and passed.",
    verified_with_warnings: "Verified with warnings - nothing blocking failed, but some checks failed or could not run.",
    incomplete: "NOT fully verified - a required check could not run, so it is not known whether it passes.",
    failed: "FAILED verification - at least one required check failed.",
    unverified: "NOT verified - no verification has run on this version.",
  };
  return [
    "# Verification",
    "",
    label[v.outcome] ?? v.outcome,
    ...(v.stale ? ["", "The project changed after this verification ran, so it may not describe this export."] : []),
    "",
    `Checked ${v.completedAt}: ${v.passed} passed, ${v.failed} failed, ${v.errored} could not run, ${v.skipped} skipped.`,
    ...(v.blocking.length ? ["", "Blocking:", ...v.blocking.map((b) => `- ${b}`)] : []),
    ...(v.warnings.length ? ["", "Warnings:", ...v.warnings.map((w) => `- ${w}`)] : []),
    "",
    "Automated checks cover compilation, every page loading, runtime errors, links, forms,",
    "automatically detectable accessibility problems and the app's own behaviour tests. They are",
    "not a certification of accessibility, security or fitness for any purpose.",
    "",
  ].join("\n");
}

const readIfExists = (file: string) => fs.readFile(file).catch(() => null);

const safeRelative = (rel: string) => {
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^home\/user\//, "");
  return clean && !clean.split("/").includes("..") ? clean : null;
};

/**
 * Every file the finished project consists of, keyed by its path in the
 * project root.
 *
 * Split out of buildProjectArchive so a deploy and a download are assembled
 * the same way. They were one function, which meant deploying would have had
 * to build a zip and read it back out again - and any divergence between the
 * two would show up as "the download works but the deployed site is broken".
 */
export async function collectProjectFiles(
  input: ArchiveInput,
): Promise<Map<string, Buffer | string>> {
  const out = new Map<string, Buffer | string>();

  const written = new Map<string, string>();
  for (const [rel, content] of Object.entries(input.files)) {
    const clean = safeRelative(rel);
    if (clean) written.set(clean, content);
  }

  /*
   * Which files: the starter project's, every file written for this project,
   * and - when the workspace holds it - everything under app/, which also
   * catches files made with the terminal rather than the write tool. Nothing
   * else in the workspace: it holds a whole starter project, and only app/ is
   * generated.
   */
  const templateFiles = input.templateDir ? await walk(input.templateDir) : [];
  const live = input.ownsWorkspace ? input.workspaceDir : null;
  const paths = new Set([...templateFiles, ...written.keys()]);
  if (live) {
    for (const rel of await walk(path.join(live, "app"), "app/")) paths.add(rel);
  }
  paths.delete("README.md"); // replaced below with one about this project

  /*
   * Which content: what is on disk in the workspace when it holds this
   * project - that is exactly what the preview is running, including any
   * change made after a file was first written - then the recorded file, then
   * the starter's copy.
   */
  for (const rel of paths) {
    const content =
      (live && (await readIfExists(path.join(live, rel)))) ??
      written.get(rel) ??
      (input.templateDir ? await readIfExists(path.join(input.templateDir, rel)) : null);
    if (content !== null && content !== undefined) out.set(rel, content);
  }

  if (input.workspaceDir) {
    for (const rel of referencedPublicFiles(input.files)) {
      const bytes = await readIfExists(path.join(input.workspaceDir, "public", rel));
      if (bytes) out.set(`public/${rel}`, bytes);
    }
  }

  // Named for the project, and listing anything the code imports that it does
  // not - packages the agent installed without the workspace holding them now.
  const pkgRaw = out.get("package.json");
  if (pkgRaw !== undefined) {
    try {
      const pkg = JSON.parse(
        typeof pkgRaw === "string" ? pkgRaw : pkgRaw.toString("utf8"),
      );
      pkg.name = projectSlug(input.name);
      for (const dep of missingDependencies(Object.fromEntries(written), pkg)) {
        pkg.dependencies = { ...pkg.dependencies, [dep]: "latest" };
      }
      out.set("package.json", JSON.stringify(pkg, null, 2) + "\n");
    } catch {
      // Keep it as copied.
    }
  }

  for (const rel of [...out.keys()]) {
    if (NEVER_EXPORT.test(rel)) out.delete(rel);
  }
  out.set("README.md", readme(input, out));
  if (input.verification) out.set("VERIFICATION.md", verificationNote(input.verification));
  return out;
}

/** A name that is safe as a package name, a filename and a Vercel project id. */
export function projectSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "pixe-site"
  );
}

export async function buildProjectArchive(input: ArchiveInput): Promise<Buffer> {
  const zip = new JSZip();
  for (const [rel, content] of await collectProjectFiles(input)) {
    zip.file(rel, content);
  }
  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}