import prisma from "./db";
import { primaryModel } from "./model";
import { readTrace, summarizeTrace, type TraceSummary } from "./call-trace";

/**
 * Lessons from earlier runs, carried into the next ones.
 *
 * "Every agent mistake becomes a permanent fix" (Hashimoto) - but a memory the
 * agent writes itself is also the easiest place to plant an instruction that
 * outlives the run: a repository file or a web page talks the model into
 * "remembering" something, and every later run obeys it. Persistent-memory
 * poisoning against Claude Code and OpenClaw succeeded that way most of the
 * time in a 2026 study, and defences around the prompt did little once the
 * memory was written.
 *
 * So the write path is the trust boundary. Only two things write a lesson:
 *
 *   - "observed": code, from a run's own trace (src/lib/call-trace.ts), with a
 *     fixed sentence per kind of evidence. The only variable parts are a tool
 *     name that is checked against a strict pattern, and counts.
 *   - "user": the person, in Settings.
 *
 * No tool lets a model write one. A lesson is shown to the agents as
 * background ("earlier runs with this model showed..."), and the user can
 * switch off or delete any of them.
 */

export interface LessonDraft {
  scope: "model" | "repo" | "project" | "global";
  scopeKey: string;
  key: string;
  text: string;
  evidence: string;
}

/** A tool name, as the only model-supplied part a lesson may contain. */
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

export function deriveLessons(summary: TraceSummary, ctx: { model: string }): LessonDraft[] {
  const model = primaryModel(ctx.model);
  if (!model || summary.modelCalls === 0) return [];
  const out: LessonDraft[] = [];
  const add = (key: string, text: string, evidence: string) => out.push({ scope: "model", scopeKey: model, key, text, evidence });

  const malformed = summary.repairedCalls + summary.droppedCalls.filter((d) => !/not available/.test(d.reason)).length;
  if (malformed >= 2) {
    add(
      "malformed-tool-calls",
      "This model has sent malformed tool-call arguments before. Keep each call's arguments small - a long file goes in a call of its own - and make sure the JSON is complete before you send it.",
      `${malformed} malformed tool calls in one run`,
    );
  }

  for (const tool of summary.unknownTools.filter((t) => TOOL_NAME.test(t))) {
    add(
      `unknown-tool:${tool}`,
      `This model has called ${tool} in a step that does not offer it. Use only the tools listed for the step you are in.`,
      `called ${tool} where it was not offered`,
    );
  }

  for (const [tool, count] of Object.entries(summary.worstRepeat)) {
    if (count >= 5 && TOOL_NAME.test(tool)) {
      add(
        `repeat-loop:${tool}`,
        `This model has got stuck calling ${tool} with the same arguments again and again. After a result, act on it - change the arguments or the approach - instead of calling ${tool} unchanged.`,
        `${tool} called ${count} times in a row with identical arguments`,
      );
    }
  }

  if (summary.historyTrims >= 3) {
    add(
      "context-pressure",
      "Runs with this model have hit its context limit. Read only the files you need, read each one once, and keep replies short.",
      `history cut to fit on ${summary.historyTrims} turns`,
    );
  }
  return out;
}

/** Derive and store the lessons of one run. Repeated evidence raises a lesson's count; a disabled lesson stays disabled. */
/*
 * PIXE_LESSONS=off: neither read nor written. The eval runner sets it, so the
 * harness under test does not change from one task to the next as lessons
 * accumulate - unless lessons themselves are what is being measured.
 */
const lessonsOff = () => process.env.PIXE_LESSONS === "off";

export async function recordRunLessons(input: { userId: string; projectId: string; runId: string | null; model: string }): Promise<LessonDraft[]> {
  if (lessonsOff()) return [];
  const drafts = deriveLessons(summarizeTrace(readTrace(input.projectId, input.runId)), { model: input.model });
  for (const d of drafts) {
    await prisma.lesson.upsert({
      where: { userId_scope_scopeKey_key: { userId: input.userId, scope: d.scope, scopeKey: d.scopeKey, key: d.key } },
      create: { userId: input.userId, ...d, source: "observed" },
      update: { hits: { increment: 1 }, evidence: d.evidence, lastSeenAt: new Date() },
    });
  }
  return drafts;
}

const BLOCK_CHARS = Number(process.env.PIXE_LESSONS_CHARS ?? 1_200);

/** The active lessons that apply to this run, most-seen first. */
export async function lessonsFor(input: { userId: string; model: string; repoUrl?: string | null; projectId: string }) {
  const model = primaryModel(input.model);
  const rows = await prisma.lesson.findMany({
    where: {
      userId: input.userId,
      active: true,
      OR: [
        { scope: "global" },
        { scope: "model", scopeKey: model },
        { scope: "project", scopeKey: input.projectId },
        ...(input.repoUrl ? [{ scope: "repo", scopeKey: input.repoUrl }] : []),
      ],
    },
    orderBy: [{ source: "desc" }, { hits: "desc" }, { lastSeenAt: "desc" }],
    take: 12,
  });
  return rows;
}

/** The system-prompt block for those lessons, or "" when there are none. */
export function lessonsBlock(lessons: { text: string; source: string }[]): string {
  if (!lessons.length) return "";
  const lines: string[] = [];
  let used = 0;
  for (const l of lessons) {
    const line = `- ${l.text}${l.source === "user" ? " (from the user)" : ""}`;
    if (used + line.length > BLOCK_CHARS) break;
    lines.push(line);
    used += line.length;
  }
  return `Lessons from earlier runs:\n${lines.join("\n")}`;
}

/** Lessons for a run, as prompt text - never throws; a lesson is not worth failing a run over. */
export async function lessonsPromptFor(input: { userId: string; model: string; repoUrl?: string | null; projectId: string }): Promise<string> {
  if (lessonsOff()) return "";
  try {
    return lessonsBlock(await lessonsFor(input));
  } catch (e) {
    console.warn("[lessons] not loaded:", (e as Error)?.message);
    return "";
  }
}
