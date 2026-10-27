import type { SpecRequirements } from "@/lib/spec-detect";
import type { AppSpec } from "@/lib/app-spec/schema";

import type { CheckCategory, CheckResult, CheckSeverity, Evidence } from "./types";

/**
 * What a verification run needs to know about the thing it is verifying.
 *
 * Deliberately smaller than PixeSandbox: checks read files and run commands,
 * and the browser checks reach the preview from the Pixe process itself, so a
 * fake built on a temp directory is enough to test everything but the browser.
 */
export interface VerifySandbox {
  internalPort: number;
  files: { read(filePath: string): Promise<string> };
  commands: {
    run(
      command: string,
      opts?: { onStdout?: (d: string) => void; onStderr?: (d: string) => void },
    ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  };
}

export interface VerifyTarget {
  projectId: string;
  sandbox: VerifySandbox;
  /** The preview as the Pixe process reaches it, e.g. http://localhost:3104. */
  previewUrl: string;
  /** Every file recorded for the project, newest content. */
  files: Record<string, string>;
  /** Tail of the dev server's output, where compile errors actually appear. */
  readServerLog?: (maxChars: number) => Promise<string>;
  /**
   * On-disk locations, for the checks that need a real directory (the isolated
   * production build). Null for cloud sandboxes, where those checks are skipped
   * with that reason rather than silently omitted.
   */
  dirs?: { workspace: string; template: string } | null;
  /** A prescriptive spec's mechanically checkable requirements (spec mode). */
  prescriptiveSpec?: SpecRequirements | null;
  /** The application spec for a full-stack build. */
  appSpec?: AppSpec | null;
  /** How long to let effects and intro animations run before judging a page. */
  settleMs: number;
  /** Where to keep screenshots taken as evidence; omitted means none are kept. */
  saveScreenshot?: (png: Buffer, label: string) => Promise<string | null>;
}

export interface CommandOutcome {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Set when the command could not be run at all. */
  spawnError?: string;
}

/**
 * Whether a check's command never actually ran.
 *
 * Every verification command ends in `; true`, so the shell itself exits 0
 * whenever it ran. A non-zero exit with no output is the shell failing to
 * start - and a check that reads empty output as "clean" would report a pass
 * for a type check that never happened. That is what this rules out.
 */
export function didNotRun(r: CommandOutcome): boolean {
  return Boolean(r.spawnError) || (r.exitCode !== 0 && !r.stdout.trim() && !r.stderr.trim());
}

/**
 * Runs a command and always resolves.
 *
 * The local sandbox rejects on a non-zero exit (matching E2B), which is right
 * for agent tools and wrong here: a type checker that exits 2 is a result, not
 * an exception, and a check must be able to tell "tsc found errors" from "tsc
 * could not be started".
 */
export async function runCommand(
  sandbox: VerifySandbox,
  command: string,
): Promise<CommandOutcome> {
  try {
    const r = await sandbox.commands.run(command);
    return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", exitCode: r.exitCode ?? 0 };
  } catch (e) {
    const err = e as Error & { stdout?: string; stderr?: string; exitCode?: number };
    if (typeof err.exitCode === "number") {
      return { stdout: err.stdout ?? "", stderr: err.stderr ?? "", exitCode: err.exitCode };
    }
    return { stdout: "", stderr: "", exitCode: -1, spawnError: err?.message ?? String(e) };
  }
}

export async function readOrNull(sandbox: VerifySandbox, file: string): Promise<string | null> {
  try {
    return await sandbox.files.read(file);
  } catch {
    return null;
  }
}

/** Builds a result while timing it, so every check reports its own duration. */
export async function timed(
  base: { id: string; category: CheckCategory; name: string; severity: CheckSeverity; route?: string; file?: string; repairable?: boolean },
  fn: () => Promise<{
    status: CheckResult["status"];
    message: string;
    evidence?: Evidence[];
    skippedReason?: string;
    severity?: CheckSeverity;
  }>,
): Promise<CheckResult> {
  const started = Date.now();
  try {
    const r = await fn();
    return {
      id: base.id,
      category: base.category,
      name: base.name,
      severity: r.severity ?? base.severity,
      status: r.status,
      message: r.message,
      ...(base.route ? { route: base.route } : {}),
      ...(base.file ? { file: base.file } : {}),
      ...(r.evidence?.length ? { evidence: r.evidence } : {}),
      ...(r.skippedReason ? { skippedReason: r.skippedReason } : {}),
      repairable: base.repairable ?? true,
      durationMs: Date.now() - started,
    };
  } catch (e) {
    // A check that throws could not run - recorded as such, never as a pass.
    return {
      id: base.id,
      category: base.category,
      name: base.name,
      severity: base.severity,
      status: "error",
      message: `The check could not run: ${(e as Error)?.message ?? String(e)}`,
      ...(base.route ? { route: base.route } : {}),
      ...(base.file ? { file: base.file } : {}),
      repairable: false,
      durationMs: Date.now() - started,
    };
  }
}

export const skipped = (
  base: { id: string; category: CheckCategory; name: string; severity: CheckSeverity; route?: string },
  reason: string,
): CheckResult => ({
  ...base,
  status: "skipped",
  message: reason,
  skippedReason: reason,
  repairable: false,
  durationMs: 0,
});
