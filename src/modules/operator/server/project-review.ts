import { parsePatch } from "diff";
import { z } from "zod";

import type { Operator, OperatorWork } from "@/generated/client";
import { retrieve } from "@/lib/documents";
import { PROJECT_REVIEW_CAPABILITIES, type ProjectReviewCapability } from "../spec";
import { audit, escalateWork, OPEN_WORK, ownedScope, stepCost, stepLimit, SYSTEM, type Tx } from "./store";

export const projectReviewPrefix = "project-review:";
export const projectReviewSteps = { reviewProject: "Review scoped project evidence" } as const;
type Kind = Exclude<ProjectReviewCapability, "previewWatch">;
type Signal = { kind: Kind; key: string; title: string; priority: number };

function decode(raw: string | null) {
  try { return JSON.parse(raw ?? "null") as unknown; } catch { return null; }
}

export const analysisSchema = z.object({
  kind: z.enum(["researchReview", "gitReview"]),
  changed: z.array(z.string()), verified: z.array(z.string()), open: z.array(z.string()),
  links: z.array(z.object({ label: z.string(), href: z.string() })),
});
type Analysis = z.infer<typeof analysisSchema>;

export function readAnalysis(raw: string | null) {
  const value = analysisSchema.safeParse(decode(raw));
  return value.success ? value.data : null;
}

export function enabledFor(operator: Pick<Operator, "capabilities">, capability: ProjectReviewCapability) {
  const values = decode(operator.capabilities);
  return Array.isArray(values) && values.includes(capability);
}

const resultFilter = (projectId: string, now: Date) => ({ projectId, role: "ASSISTANT", type: "RESULT", createdAt: { lte: now } });
const fragmentFilter = (projectId: string, now: Date) => ({ message: resultFilter(projectId, now), branch: { not: null } });
const researchFilter = (projectId: string, now: Date) => ({ ...resultFilter(projectId, now), content: { contains: "\nSources:\n[S" } });

export async function latestProjectSignal(db: Tx, operator: Operator, mode: string, now: Date): Promise<Signal | null> {
  if (mode === "repo" && enabledFor(operator, "gitReview")) {
    const change = await db.fragment.findFirst({ where: fragmentFilter(operator.projectId, now), orderBy: [{ updatedAt: "desc" }, { id: "desc" }], select: { id: true, updatedAt: true, checksPassed: true } });
    if (change) return {
      kind: "gitReview", key: `fragment:${change.id}:${change.updatedAt.getTime()}`,
      title: change.checksPassed === false ? "Investigate failing checks on the latest Git change" : "Review the latest Git change and handoff",
      priority: change.checksPassed === false ? 88 : 64,
    };
  }
  if (mode === "chat" && enabledFor(operator, "researchReview")) {
    const [document, answer] = await Promise.all([
      db.document.findFirst({ where: { projectId: operator.projectId, createdAt: { lte: now } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true } }),
      db.message.findFirst({ where: researchFilter(operator.projectId, now), orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true } }),
    ]);
    if (document && (!answer || document.createdAt > answer.createdAt)) return { kind: "researchReview", key: `document:${document.id}`, title: "Review new research material for evidence and gaps", priority: 66 };
    if (answer) return { kind: "researchReview", key: `answer:${answer.id}`, title: "Check sources and follow-up questions in the latest research", priority: 65 };
  }
  return null;
}

export async function proactiveReview(db: Tx, operator: Operator, mode: string, now: Date) {
  if (!operator.proactive || operator.autonomy < 1) return null;
  const signal = await latestProjectSignal(db, operator, mode, now);
  if (!signal) return null;
  const sourceKey = `${projectReviewPrefix}${signal.kind}:${signal.key}`;
  const prior = await db.operatorWork.findFirst({ where: { operatorId: operator.id, OR: [{ sourceKey }, { sourceKey: { startsWith: `${projectReviewPrefix}${signal.kind}:` }, status: { in: OPEN_WORK } }] }, select: { id: true } });
  return prior ? null : { sourceKey, title: signal.title, priority: signal.priority, origin: "self" };
}

const httpLink = (href: string | null | undefined) => {
  try { const url = new URL(href ?? ""); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
};

const getExcerpt = (text: string, max = 360) => text.replace(/\s+/g, " ").trim().slice(0, max);

const chunkSchema = z.array(z.object({ i: z.number(), text: z.string(), page: z.number().optional(), heading: z.string().optional() }));

async function reviewResearch(db: Tx, operator: Operator, work: OperatorWork, signal: string, now: Date): Promise<Analysis> {
  const [type, sourceId] = signal.split(":");
  const [docs, answer] = await Promise.all([
    db.document.findMany({ where: { projectId: operator.projectId, createdAt: { lte: now }, ...(type === "document" ? { id: sourceId } : {}) }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, name: true, chunks: true } }),
    type === "document" ? null : db.message.findFirst({ where: { ...researchFilter(operator.projectId, now), ...(type === "answer" ? { id: sourceId } : {}) }, orderBy: { createdAt: "desc" }, select: { content: true } }),
  ]);
  const documents = docs.map(({ name, chunks }) => ({ name, chunks: (chunkSchema.safeParse(decode(chunks)).data ?? []).slice(0, 160) }));
  const passages = retrieve(documents, `${work.title} ${operator.mission}`, 4);
  const excerpts = passages.length ? passages : documents.slice(0, 3).flatMap(({ name, chunks }) => chunks.slice(0, 1).map((chunk) => ({ ...chunk, documentName: name })));
  const result: Analysis = { kind: "researchReview", changed: [], verified: [], open: [], links: [] };
  if ((type === "document" && !docs.length) || (type === "answer" && !answer)) {
    result.open.push("The research item that triggered this review is no longer available. Run a fresh review after restoring it.");
    return result;
  }
  result.changed.push(...excerpts.map((passage) => `${passage.documentName}${passage.page ? ` · page ${passage.page}` : ` · passage ${passage.i + 1}`}: “${getExcerpt(passage.text)}”`));
  if (excerpts.length) result.verified.push(`${excerpts.length} excerpt${excerpts.length === 1 ? " was" : "s were"} retrieved from saved project documents.`);
  const limitation = excerpts.flatMap(({ text }) => text.match(/[^.!?]+[.!?]?/g) ?? []).find((line) => /\b(?:only (?:measured|included|covers?|sampled|looked)|not measured|unverified|preliminary|inconclusive|small sample)\b/i.test(line));
  if (limitation) result.open.push(`Evidence limit: “${getExcerpt(limitation)}” Find evidence that covers the missing scope before generalizing.`);
  if (!passages.length && excerpts.length) result.open.push("No passage matched the assignment closely. The excerpts give starting context for a more focused question.");
  if (answer) {
    const [summary, bibliography] = answer.content.split("\nSources:\n", 2);
    if (summary.trim()) result.changed.push(`Saved research excerpt: “${getExcerpt(summary, 650)}”`);
    const sources = [...(bibliography ?? "").matchAll(/^\[S\d+\]\s+(.+?)\s+-\s+(https?:\/\/\S+)\s*$/gm)].slice(0, 12);
    for (const [, label, raw] of sources) {
      const href = httpLink(raw);
      if (href) result.links.push({ label: getExcerpt(label, 140), href });
    }
    const savedCheck = answer.content.split("\n").reverse().find((line) => /^Checked:/i.test(line));
    if (savedCheck) result.verified.push(`Saved research run: ${getExcerpt(savedCheck)}`);
    result.open.push("Recheck important conclusions against their source pages before relying on them. This review used the saved research and bibliography.");
  }
  if (!result.changed.length) result.open.push("Add a research answer with sources or upload evidence, then run the review again.");
  return result;
}

async function reviewGit(db: Tx, operator: Operator, signal: string, now: Date): Promise<Analysis> {
  const fragmentId = signal.startsWith("fragment:") ? signal.split(":")[1] : undefined;
  const fragment = await db.fragment.findFirst({
    where: { ...fragmentFilter(operator.projectId, now), ...(fragmentId ? { id: fragmentId } : {}) }, orderBy: { createdAt: "desc" },
    select: { title: true, branch: true, commitSha: true, diff: true, files: true, checksPassed: true, checksOutput: true, pullRequestUrl: true },
  });
  const result: Analysis = { kind: "gitReview", changed: [], verified: [], open: [], links: [] };
  if (!fragment) {
    result.open.push("There is no saved Git result for this review. Run a Git task in this project and review its result.");
    return result;
  }
  const files = new Set(Object.keys(fragment.files ?? {}));
  if (fragment.diff.length < 2_000_000) {
    try {
      for (const patch of parsePatch(fragment.diff)) {
        const name = patch.newFileName === "/dev/null" ? patch.oldFileName : patch.newFileName;
        if (name) files.add(name.replace(/^[ab]\//, ""));
      }
    } catch { /* The stored file list still describes the recorded change. */ }
  }
  result.changed.push(`${fragment.title} · ${fragment.branch}${fragment.commitSha ? ` · commit ${fragment.commitSha}` : ""}.`);
  if (files.size) result.changed.push(`${files.size} recorded changed files: ${[...files].slice(0, 12).join(", ")}${files.size > 12 ? " (see the project diff for the rest)" : ""}.`);
  if ([...files].some((name) => /(?:^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|requirements\.txt|pyproject\.toml)$/.test(name))) {
    result.open.push("Dependency files changed. Confirm the dependency update was intentional and check that a clean install succeeds.");
  }
  if (fragment.checksPassed === true) result.verified.push("Checks passed in the saved Git run.");
  else result.open.push(fragment.checksPassed === false ? "The saved Git run has failed checks. Review its output and rerun the checks before merging." : "The saved Git result has no recorded check outcome. Run the project checks before merging.");
  if (fragment.checksOutput?.trim()) {
    const detail = `Saved check output: ${getExcerpt(fragment.checksOutput, 650)}`;
    (fragment.checksPassed === true ? result.verified : result.open).push(detail);
  }
  const href = httpLink(fragment.pullRequestUrl);
  if (href) result.links.push({ label: "Open the recorded pull request", href });
  return result;
}

export async function runProjectReview(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const key = work.sourceKey?.slice(projectReviewPrefix.length) ?? "";
  const colon = key.indexOf(":");
  const kind = key.slice(0, colon);
  const project = await ownedScope(db, operator);
  if ((kind !== "researchReview" && kind !== "gitReview") || project?.mode !== PROJECT_REVIEW_CAPABILITIES[kind].mode || !enabledFor(operator, kind) || operator.autonomy < 1 || (work.origin === "self" && !operator.proactive)) {
    await escalateWork(db, work, now, "The review needs the matching project, its read-only capability, and autonomy level 1 or higher.");
    return;
  }
  const unitPaise = stepCost();
  const limit = await stepLimit(db, operator, work, unitPaise, 1, now, true);
  if (limit) return escalateWork(db, work, now, limit);
  const signal = key.slice(colon + 1);
  const result = kind === "researchReview" ? await reviewResearch(db, operator, work, signal, now) : await reviewGit(db, operator, signal, now);
  await db.operatorWork.update({ where: { id: work.id }, data: {
    status: result.changed.length ? "recommended" : "escalated", nextStep: 1, observation: JSON.stringify(result),
    reason: result.changed.length ? null : result.open[0],
    plan: JSON.stringify({ steps: ["reviewProject"], mode: operator.status === "shadow" ? "shadow" : "active", unitPaise }),
    draft: [...result.changed, ...result.verified, ...result.open].join("\n"),
  } });
  await audit(db, operator.id, SYSTEM, "project_evidence_reviewed", now, { target: work.id, step: "reviewProject", costPaise: unitPaise, detail: kind });
}
