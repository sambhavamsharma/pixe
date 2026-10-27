import type { AppSpec } from "@/lib/app-spec/schema";
import { envNames } from "@/lib/verification/checks-static";
import { generateFullstackApp } from "@/lib/fullstack/codegen";
import { recordLiveFiles } from "@/lib/run-context";

/**
 * Puts a generated backend into a project's sandbox.
 *
 * Writes the files, records them so the next run and the export carry them,
 * gives the preview its own environment (never exported), and creates the
 * database. On a follow-up only the data layer is regenerated: pages the
 * build agents have since designed are left alone, and only pages that do
 * not exist yet are added.
 */

export interface BackendSandbox {
  files: {
    read(p: string): Promise<string>;
    write(p: string, c: string): Promise<unknown>;
  };
  commands: { run(c: string): Promise<{ stdout: string; stderr: string; exitCode: number }> };
}

export interface BackendResult {
  written: string[];
  /** Whether the Prisma client was generated and the database created. */
  databaseReady: boolean;
  setupOutput: string;
}

const readOr = async (s: BackendSandbox, p: string) => {
  try {
    return await s.files.read(p);
  } catch {
    return null;
  }
};

export async function buildBackend(args: {
  projectId: string;
  sandbox: BackendSandbox;
  spec: AppSpec;
  /** "full" on a new build; "data-layer" when pages may already be designed. */
  mode: "full" | "data-layer";
  log: (label: string, detail?: string) => Promise<void>;
}): Promise<BackendResult> {
  const { sandbox, spec } = args;
  const app = generateFullstackApp(spec, { packageJson: await readOr(sandbox, "package.json") });

  const toWrite: Record<string, string> = {};
  for (const [rel, content] of Object.entries(app.files)) {
    const isPage = rel.startsWith("app/") && !rel.startsWith("app/api/");
    if (args.mode === "data-layer" && isPage && (await readOr(sandbox, rel)) !== null) continue;
    toWrite[rel] = content;
  }
  for (const [rel, content] of Object.entries(toWrite)) await sandbox.files.write(rel, content);
  await recordLiveFiles(args.projectId, toWrite);

  // The preview's own .env: only keys it lacks are added, nothing is overwritten.
  const existing = (await readOr(sandbox, ".env")) ?? "";
  const have = envNames(existing);
  const add = Object.entries(app.previewEnv).filter(([k]) => !have.has(k));
  if (add.length) {
    await sandbox.files.write(".env", `${existing.trimEnd()}${existing.trim() ? "\n" : ""}${add.map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
  }

  await args.log(
    args.mode === "full" ? "Generated the database, API and pages" : "Updated the data layer",
    `${spec.entities.map((e) => e.pluralLabel).join(", ")} - ${Object.keys(toWrite).length} file(s)`,
  );

  let output = "";
  let ok = true;
  for (const command of app.setupCommands) {
    try {
      const r = await sandbox.commands.run(command);
      output += r.stdout + r.stderr;
    } catch (e) {
      ok = false;
      const err = e as { stdout?: string; stderr?: string; message?: string };
      output += (err.stdout ?? "") + (err.stderr ?? err.message ?? "");
      break;
    }
  }
  await args.log(ok ? "Database ready" : "Database setup failed", ok ? "prisma generate + db push" : output.slice(-400));

  return { written: Object.keys(toWrite), databaseReady: ok, setupOutput: output };
}

/** Re-creates the client and database after the schema changed under an agent's hands. */
export async function syncDatabase(sandbox: BackendSandbox): Promise<{ ok: boolean; output: string }> {
  try {
    const a = await sandbox.commands.run("cd /home/user && npx prisma generate");
    const b = await sandbox.commands.run("cd /home/user && npx prisma db push --skip-generate --accept-data-loss");
    return { ok: true, output: a.stdout + b.stdout };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: (err.stdout ?? "") + (err.stderr ?? err.message ?? "") };
  }
}
