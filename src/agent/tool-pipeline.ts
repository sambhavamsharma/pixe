import type { Tool } from "@inngest/agent-kit";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { appendTrace, traceRoot } from "@/lib/call-trace";

/**
 * One path every tool call goes through, whichever agent makes it.
 *
 * Limits, loop detection and tracing used to be either missing or spread
 * through individual tools. DeepSeek Harness puts every call through the same
 * fixed sequence (hooks before, the tool, a post step that can replace the
 * result or add to it); this is that sequence for agent-kit, which offers no
 * hook of its own - so each tool's handler is wrapped instead:
 *
 *   before  -> canonical key, repeat count
 *   run     -> the tool, timed; a throw is recorded and passed on unchanged
 *   after   -> an oversized result is cut to head + tail (the full text kept
 *              for readToolOutput); a reminder is added on a repeated call;
 *              after-hooks may append text (skills, src/agent/skills.ts)
 *   record  -> one trace line (src/lib/call-trace.ts)
 *
 * The reminder is advisory, never a veto (DeepSeek's repeat-tool-reminder
 * does the same): a stuck model is told what it is doing, gently at the
 * first threshold and in detail after, and can still finish or change course.
 */

export interface PipelineOptions {
  projectId: string;
  runId: string | null;
  /** Results longer than this are cut. */
  maxInlineChars: number;
  headChars: number;
  tailChars: number;
  /** Consecutive identical calls that trigger a reminder. */
  thresholds: number[];
  onReminder?: (agent: string, tool: string, count: number) => void;
  /**
   * Run after each call, in order; a returned string is appended to what the
   * model sees. Never sees, and cannot change, what the tool did.
   */
  after?: AfterToolHook[];
}

export type AfterToolHook = (call: { agent: string; tool: string; args: unknown; result: string }) => string | null;

export const DEFAULT_PIPELINE: Omit<PipelineOptions, "projectId" | "runId"> = {
  maxInlineChars: 12_000,
  headChars: 8_000,
  tailChars: 2_000,
  thresholds: [3, 5, 8],
};

/** For a model with a small context: a 20k-character file is most of an 8k window. */
export const SMALL_CONTEXT_PIPELINE: Pick<PipelineOptions, "maxInlineChars" | "headChars" | "tailChars"> = {
  maxInlineChars: 6_000,
  headChars: 4_000,
  tailChars: 1_200,
};

/* ------------------------------------------------------------ canonical key */

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) out[k] = sortJson((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}

/** Arguments that differ only in key order are the same call. */
export function canonicalArgs(args: unknown): string {
  try {
    return JSON.stringify(sortJson(args ?? {}));
  } catch {
    return String(args);
  }
}

/* ------------------------------------------------------------ repeat guard */

export class RepeatTracker {
  private chains = new Map<string, { key: string; count: number }>();

  /** Advance the agent's chain with this call and return the run length. */
  observe(agent: string, tool: string, args: unknown): number {
    const key = JSON.stringify([tool, canonicalArgs(args)]);
    const chain = this.chains.get(agent);
    const count = chain && chain.key === key ? chain.count + 1 : 1;
    this.chains.set(agent, { key, count });
    return count;
  }
}

export function repeatReminder(tool: string, count: number, args: string, thresholds: number[]): string | null {
  const sorted = [...thresholds].sort((a, b) => a - b);
  if (!sorted.includes(count)) return null;
  if (count === sorted[0]) {
    return (
      `[Pixe: you have now called ${tool} ${count} times in a row with identical arguments. ` +
      `Read the result above before calling it again: if the task is not done, change your approach or the arguments instead of repeating the call.]`
    );
  }
  const preview = args.length > 300 ? `${args.slice(0, 300)}… (+${args.length - 300} chars)` : args;
  return (
    `[Pixe: repeated tool call detected - ${tool} × ${count}, arguments ${preview}. ` +
    `These calls are not making progress. Do not call ${tool} with these arguments again. ` +
    `Act on the latest result: fix what it reports, try something different, or finish if you already have what you need.]`
  );
}

/* ------------------------------------------------------- oversized results */

/**
 * Keep the head and the tail.
 *
 * Repo mode used to cut file reads at 20,000 characters, keeping only the
 * start - and the end of a log or a test run is where the error is. DeepSeek
 * Harness keeps both ends (4,096 + 1,024 by default); so does this.
 */
export function pruneMiddle(
  text: string,
  opts: { maxInlineChars: number; headChars: number; tailChars: number },
  handle: string,
): string | null {
  if (text.length <= opts.maxInlineChars) return null;
  const omitted = text.length - opts.headChars - opts.tailChars;
  return (
    text.slice(0, opts.headChars) +
    `\n\n[Pixe: ${omitted} characters omitted from the middle of this result (${text.length} in all). ` +
    `Read them with readToolOutput({ "id": "${handle}", "offset": ${opts.headChars}, "length": null }) before relying on them - ` +
    `never rewrite a whole file from this cut-down view.]\n\n` +
    text.slice(text.length - opts.tailChars)
  );
}

/* ----------------------------------------------------------------- pipeline */

type AnyTool = Tool.Any;
type Handler = AnyTool["handler"];

/** Where a project's kept outputs live: next to its traces, one folder per run. */
export const spillDir = (projectId: string, runId: string | null): string =>
  path.join(traceRoot(), projectId.replace(/[^A-Za-z0-9_.-]/g, "_"), `${(runId ?? "adhoc").replace(/[^A-Za-z0-9_.-]/g, "_")}.spill`);

const SPILL_ID = /^out-[0-9a-f]{12}$/;

export class ToolPipeline {
  readonly repeats = new RepeatTracker();
  private spilled = new Map<string, string>();

  constructor(readonly opts: PipelineOptions) {}

  /**
   * Keep text the model was not shown in full, for readToolOutput.
   *
   * On disk, not only in memory (Strands' context offloader keeps an archive
   * for the same reason): a worker restart or a resumed run used to lose every
   * cut result, so a note saying "read the rest with readToolOutput" pointed at
   * nothing. The id is a hash of the text, so the same output kept twice - the
   * history budget cuts the same old result on every turn - is one file, and
   * an id never collides between two pipelines of the same run.
   */
  spill(text: string): string {
    const id = `out-${createHash("sha1").update(text).digest("hex").slice(0, 12)}`;
    if (!this.spilled.has(id)) {
      this.spilled.set(id, text);
      if (this.opts.projectId) {
        try {
          const dir = spillDir(this.opts.projectId, this.opts.runId);
          const file = path.join(dir, `${id}.txt`);
          if (!fs.existsSync(file)) {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(file, text);
          }
        } catch (e) {
          console.warn("[pipeline] could not keep an output on disk:", (e as Error)?.message);
        }
      }
    }
    return id;
  }

  /** Memory first, then this run's folder, then any earlier run of the project (a resumed run). */
  private findSpill(id: string): string | null {
    const hit = this.spilled.get(id);
    if (hit != null) return hit;
    if (!SPILL_ID.test(id) || !this.opts.projectId) return null;
    const own = path.join(spillDir(this.opts.projectId, this.opts.runId), `${id}.txt`);
    const projectDir = path.dirname(spillDir(this.opts.projectId, this.opts.runId));
    const candidates = [own];
    try {
      for (const d of fs.readdirSync(projectDir)) if (d.endsWith(".spill")) candidates.push(path.join(projectDir, d, `${id}.txt`));
    } catch {
      // No folder yet: nothing kept.
    }
    for (const file of candidates) {
      try {
        const text = fs.readFileSync(file, "utf8");
        this.spilled.set(id, text);
        return text;
      } catch {
        // Not in this one.
      }
    }
    return null;
  }

  readSpill(id: string, offset: number, length: number): string {
    const text = this.findSpill(id.trim());
    if (text == null) return `No saved output "${id}". Saved outputs this run: ${[...this.spilled.keys()].join(", ") || "none"}.`;
    const start = Math.max(0, Math.min(offset, text.length));
    const end = Math.min(text.length, start + Math.max(1, length));
    return (
      `[${id}: characters ${start}-${end} of ${text.length}${end < text.length ? `; continue with offset ${end}` : "; that is the end"}]\n` +
      text.slice(start, end)
    );
  }

  /** The same tool, with its handler run through the pipeline. */
  wrap<T extends AnyTool>(tool: T): T {
    if ((tool as { __piped?: boolean }).__piped) return tool;
    const original = tool.handler as Handler;
    const handler = (async (args: unknown, ctx: Parameters<Handler>[1]) => {
      const agent = ctx?.agent?.name ?? "?";
      const argText = canonicalArgs(args);
      const count = this.repeats.observe(agent, tool.name, args);
      const started = Date.now();
      let result: unknown;
      let error: string | null = null;
      try {
        result = await original(args as never, ctx as never);
      } catch (e) {
        error = (e as Error)?.message ?? String(e);
        this.record({ agent, tool: tool.name, args: argText, started, resultChars: 0, ok: false, pruned: false, repeat: count, reminder: false, error });
        throw e;
      }

      let out = result;
      let pruned = false;
      if (typeof result === "string") {
        const cut = pruneMiddle(result, this.opts, "");
        if (cut) {
          const id = this.spill(result);
          out = pruneMiddle(result, this.opts, id)!;
          pruned = true;
        }
      }

      const reminder = repeatReminder(tool.name, count, argText, this.opts.thresholds);
      if (reminder) {
        out = typeof out === "string" ? `${out}\n\n${reminder}` : out === undefined ? reminder : `${JSON.stringify(out)}\n\n${reminder}`;
        this.opts.onReminder?.(agent, tool.name, count);
      }

      const resultText = typeof result === "string" ? result : JSON.stringify(result ?? "");
      for (const hook of this.opts.after ?? []) {
        let extra: string | null = null;
        try {
          extra = hook({ agent, tool: tool.name, args, result: resultText });
        } catch (e) {
          console.warn("[pipeline] after-hook failed:", (e as Error)?.message);
        }
        if (extra) out = typeof out === "string" ? `${out}\n\n${extra}` : `${JSON.stringify(out ?? "")}\n\n${extra}`;
      }

      const chars = typeof result === "string" ? result.length : JSON.stringify(result ?? "").length;
      const failed = typeof result === "string" && /^(error|command failed|not written)\b/i.test(result.trim());
      const writesFiles = ["createOrUpdateFiles", "editFile", "writeFile"].includes(tool.name);
      const filesWritten = writesFiles && typeof result === "string"
        ? Array.from(result.matchAll(/^OK: (?:wrote|updated) ([^\r\n]{1,300})$/gm), (match) => match[1]).slice(0, 12)
        : undefined;
      this.record({ agent, tool: tool.name, args: argText, started, resultChars: chars, ok: !failed, pruned, repeat: count, reminder: Boolean(reminder), error: failed ? String(result).slice(0, 200) : null, filesWritten });
      return out;
    }) as Handler;
    return Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, { handler, __piped: true }) as T;
  }

  private record(e: {
    agent: string;
    tool: string;
    args: string;
    started: number;
    resultChars: number;
    ok: boolean;
    pruned: boolean;
    repeat: number;
    reminder: boolean;
    error: string | null;
    filesWritten?: string[];
  }): void {
    appendTrace(this.opts.projectId, this.opts.runId, {
      kind: "tool",
      agent: e.agent,
      tool: e.tool,
      args: e.args.length > 300 ? e.args.slice(0, 300) + "…" : e.args,
      latencyMs: Date.now() - e.started,
      resultChars: e.resultChars,
      ok: e.ok,
      pruned: e.pruned,
      repeat: e.repeat,
      reminder: e.reminder,
      error: e.error,
      filesWritten: e.filesWritten,
    });
  }
}
