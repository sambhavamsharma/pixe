import fs from "node:fs";
import path from "node:path";

import { createAgent, createTool, type Tool } from "@inngest/agent-kit";
import { z } from "zod";

import { appendTrace } from "@/lib/call-trace";
import { listDataFiles, parseCsv, summarizeTable } from "@/lib/data-files";
import { currentProjectId, currentRunId, noteActivity } from "@/lib/run-context";
import { toolParams } from "@/lib/tool-schema";
import { DATA_ANALYST_PROMPT } from "@/prompt-chat-teams";

import { runAgentToCompletion } from "../agent-loop";
import { clearOutputs, describeRun, prepareRunDir, runInSandbox } from "./sandbox";

/**
 * The data analyst: answers a question about uploaded tables by writing code,
 * running it in the sandbox (sandbox.ts), and reporting what the code found.
 *
 * The check is the point. A model asked "what was the average order value" can
 * write any number; here it cannot write one at all. The report carries
 * placeholders - {{avg_order_value}} - and the final script is run again from
 * nothing, in a clean folder, and the placeholders are filled from what THAT
 * run reported with result(). A hand-written figure in the report is refused
 * and sent back; so is a placeholder the run did not produce. The charts in
 * the reply are the ones the re-run drew. Bounded: three attempts at
 * finishing, then the reply says the analysis could not be checked.
 */

export interface AnalysisState {
  finishTries: number;
  final?: { report: string; charts: string[]; figures: number };
  [key: string]: unknown;
}

const MAX_FINISH_TRIES = 3;

/** {{key}} placeholders filled from the re-run's result(). */
export function fillReport(
  report: string,
  result: Record<string, unknown>,
): { text: string; unknown: string[]; handWritten: string[]; figures: number } {
  const unknown: string[] = [];
  let figures = 0;
  const text = report.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_, key: string) => {
    if (!(key in result)) {
      unknown.push(key);
      return `{{${key}}}`;
    }
    figures += 1;
    return formatValue(result[key]);
  });
  return { text, unknown: [...new Set(unknown)], handWritten: handWrittenNumbers(report), figures };
}

export function formatValue(v: unknown): string {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return String(v);
    const abs = Math.abs(v);
    const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : 2;
    return v.toLocaleString("en-US", { maximumFractionDigits: digits });
  }
  return String(v ?? "");
}

/**
 * Numbers written into the report by hand. Allowed: list numbering, small
 * whole numbers used as words ("3 charts", "top 5"), and years.
 */
export function handWrittenNumbers(report: string): string[] {
  const outside = report.replace(/\{\{[^}]*\}\}/g, " ").replace(/^\s*\d+[.)]\s/gm, " ");
  const found: string[] = [];
  for (const m of outside.matchAll(/(?<![\w.])-?\d[\d,]*(?:\.\d+)?%?(?![\w])/g)) {
    const raw = m[0];
    const n = Number(raw.replace(/[,%]/g, ""));
    if (!raw.includes(".") && !raw.includes("%") && !raw.includes(",") && Number.isInteger(n) && (Math.abs(n) <= 12 || (n >= 1900 && n <= 2100))) continue;
    found.push(raw);
  }
  return [...new Set(found)];
}

function describeFiles(dataDir: string): string {
  const files = fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter((f) => f.endsWith(".csv")) : [];
  if (!files.length) return "There are no data files in this chat yet. Ask the person to attach a CSV, TSV, JSON or XLSX file.";
  return files
    .map((f) => {
      const rows = parseCsv(fs.readFileSync(path.join(dataDir, f), "utf8").slice(0, 400_000));
      const s = summarizeTable(f, rows);
      return `${f}: ${s.rows} rows\n  ${s.columns.map((c) => `${c.name} (${c.type}${c.example ? `, e.g. ${c.example.slice(0, 24)}` : ""})`).join("\n  ")}`;
    })
    .join("\n\n");
}

export interface DataAnalysisResult {
  ok: boolean;
  reply: string;
}

export async function runDataAnalysis(input: {
  projectId: string;
  question: string;
  conversation: string;
  model: Parameters<typeof createAgent>[0]["model"];
  maxIter?: number;
}): Promise<DataAnalysisResult> {
  const runKey = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}`;
  const dirs = prepareRunDir(input.projectId, runKey);
  const files = listDataFiles(input.projectId);
  let scratch = 0;

  const describeData = createTool({
    name: "describeData",
    description: "List the data files with their row counts, columns and column types.",
    parameters: toolParams({}),
    handler: async () => describeFiles(dirs.dataDir),
  });

  const runCode = createTool({
    name: "runCode",
    description: 'Run a JavaScript (CommonJS) program in the sandbox and see what it prints. Load data with require("./pixe-data.cjs").',
    parameters: toolParams({ code: z.string() }),
    handler: async ({ code }) => {
      scratch += 1;
      const r = await runInSandbox(dirs, code, `scratch-${scratch}.cjs`);
      return describeRun(r);
    },
  });

  const finishAnalysis = createTool({
    name: "finishAnalysis",
    description:
      "Submit the final program and the report. The program is run again from scratch; every number in the report must be a {{placeholder}} naming a key the program passes to result().",
    parameters: toolParams({ script: z.string(), report: z.string() }),
    handler: async ({ script, report }, { network }: Tool.Options<AnalysisState>) => {
      const state = network!.state.data;
      state.finishTries = (state.finishTries ?? 0) + 1;
      clearOutputs(dirs.outDir);
      const r = await runInSandbox(dirs, script, "analysis.cjs");
      const problems: string[] = [];
      if (r.timedOut || r.exitCode !== 0) problems.push(`The script did not run cleanly:\n${describeRun(r, 2_000)}`);
      if (!r.result) problems.push("The script never called d.result({...}), so nothing in the report can be checked.");
      const filled = fillReport(report, r.result ?? {});
      if (filled.unknown.length) problems.push(`These placeholders are not keys of result(): ${filled.unknown.join(", ")}.`);
      if (filled.handWritten.length) {
        problems.push(
          `These numbers are written by hand: ${filled.handWritten.slice(0, 10).join(", ")}. Put each one in result() and write it as a {{placeholder}}.`,
        );
      }
      appendTrace(currentProjectId(), currentRunId(), {
        kind: "note",
        agent: "rerun-check",
        label: problems.length ? "gate: re-run check failed" : "gate: re-run check passed",
        detail: problems.length ? problems.map((p) => p.split("\n")[0]).join(" | ") : `${filled.figures} figures from a clean re-run; ${r.charts.length} charts`,
      });
      if (problems.length) {
        void noteActivity("verify", "Analysis sent back", problems[0].split("\n")[0]);
        return `Not accepted yet (attempt ${state.finishTries} of ${MAX_FINISH_TRIES}):\n- ${problems.join("\n- ")}`;
      }
      state.final = { report: filled.text, charts: r.charts, figures: filled.figures };
      void noteActivity("verify", "Analysis checked", `${filled.figures} figures reproduced by a clean re-run`);
      return "Accepted: the script re-ran cleanly and every figure in the report came from it. Reply with <analysis_done>.";
    },
  });

  const analyst = createAgent<AnalysisState>({
    name: "data-analyst",
    description: "Answers questions about uploaded data by running code",
    system: DATA_ANALYST_PROMPT,
    model: input.model,
    tools: [describeData, runCode, finishAnalysis],
  });

  await noteActivity("plan", "Analysing the data", files.join(", ") || "no data files");
  const prompt =
    (input.conversation ? `The conversation so far:\n${input.conversation}\n\n` : "") +
    `The data files: ${files.join(", ") || "(none)"}.\n\nThe question to answer:\n${input.question}`;

  const outcome = await runAgentToCompletion(analyst, prompt, {
    maxIter: input.maxIter ?? 12,
    state: { finishTries: 0 },
    doneTag: "<analysis_done>",
    name: "data-analysis",
  });
  const final = outcome.state.final;
  if (!final) {
    return {
      ok: false,
      reply:
        "I could not finish a checked analysis of that" +
        (outcome.state.finishTries ? " - the final script never passed the re-run check" : "") +
        ". Try asking a narrower question, or say which columns to use.",
    };
  }

  const charts = final.charts.map((c) => `[[chart:${runKey}/out/${c}]]`).join("\n");
  const reply =
    `${final.report.trim()}\n\n` +
    (charts ? `${charts}\n\n` : "") +
    `---\nChecked: the analysis script was run again from scratch in a sandbox, and all ${final.figures} figures above come from that run. [[file:${runKey}/analysis.cjs]]`;
  return { ok: true, reply };
}
