import { z } from "zod";
import { WEBSITE_VERSION_KINDS } from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { parseReport } from "@/lib/quality-store";
import { previewReviewPrefix } from "../spec";
import { describeComparison, readComparison } from "./comparison";
import { previewReportDetails } from "./preview-report";
import { readAnalysis } from "./project-review";
import { observationSchema } from "./report";
import { OPEN_WORK, ownedScope, type Tx } from "./store";

function decode(raw: string | null) {
  try { return JSON.parse(raw ?? "null") as unknown; } catch { return null; }
}

async function readScopedWork(db: Tx, ownerId: string, operatorId: string, workId: string) {
  const operator = await db.operator.findFirst({ where: { id: operatorId, ownerId }, select: { id: true, name: true, ownerId: true, projectId: true, timezone: true } });
  if (!operator) return null;
  const [project, work] = await Promise.all([
    ownedScope(db, operator),
    db.operatorWork.findFirst({ where: { id: workId, operatorId }, include: { report: true } }),
  ]);
  if (!project || !work) return null;
  return { operator, project, work };
}

export async function workCaptureAllowed(ownerId: string, operatorId: string, workId: string, name: string) {
  return prisma.$transaction(async (db) => {
    const scoped = await readScopedWork(db, ownerId, operatorId, workId);
    const comparison = readComparison(scoped?.work.observation ?? null);
    return [comparison?.before, comparison?.after].some((snapshot) => snapshot?.routes.some(({ desktop, mobile }) => desktop?.name === name || mobile?.name === name));
  });
}

const originText: Record<string, string> = { user: "Assigned by the owner", self: "Started by the Operator", event: "Triggered by a project event", schedule: "Scheduled review" };
const receiptPlanSchema = z.object({ mode: z.enum(["shadow", "active"]), steps: z.array(z.string()).max(8) });

export async function getWorkReceipt(ownerId: string, operatorId: string, workId: string) {
  return prisma.$transaction(async (db) => {
    const scoped = await readScopedWork(db, ownerId, operatorId, workId);
    if (!scoped) return null;
    const { project, operator, work } = scoped;
    const observation = observationSchema.safeParse(decode(work.observation)).data;
    const analysis = readAnalysis(work.observation);
    const comparison = describeComparison(work.observation, project.generation);
    const projectHref = `/projects/${project.id}`;
    const links = [{ label: "Open project and its recorded activity", href: projectHref }, ...(analysis?.links ?? [])];
    const changed = [...(analysis?.changed ?? [])];
    const verified = [...(analysis?.verified ?? [])];
    const open = [...(analysis?.open ?? [])];
    const [job, audit] = await Promise.all([
      work.websiteJobId ? db.job.findFirst({ where: { id: work.websiteJobId, projectId: project.id }, select: { id: true, kind: true, startedAt: true, finishedAt: true, status: true } }) : null,
      db.operatorAudit.findMany({ where: { operatorId, target: workId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 80, select: { event: true, step: true, detail: true, createdAt: true, costPaise: true } }),
    ]);
    const recordId = /^Verification record: ([a-z0-9_-]+)$/mi.exec(work.draft ?? "")?.[1] ?? /^Website verification ([a-z0-9_-]+):/i.exec(work.draft ?? "")?.[1];
    const run = recordId && job?.startedAt && job.finishedAt ? await db.qualityRun.findFirst({
      where: { id: recordId, projectId: project.id, status: "completed", startedAt: { gte: job.startedAt }, completedAt: { lte: job.finishedAt } },
      select: { report: true, generation: true, passed: true, failed: true, skipped: true, errored: true, startedAt: true, completedAt: true },
    }) : null;
    const report = parseReport(run?.report ?? null);
    const revision = comparison?.afterRevision ?? run?.generation;
    if (project.mode === "website" && revision !== undefined && await db.checkpoint.findFirst({
      where: { projectId: project.id, generation: revision, kind: { in: WEBSITE_VERSION_KINDS } },
      select: { id: true },
    })) {
      links.unshift({ label: `Open website revision ${revision} in History`, href: `${projectHref}?tab=history&revision=${revision}` });
    }
    if (run && report) {
      const checks = previewReportDetails(report);
      verified.push(`${checks.status} · ${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped, ${run.errored} check errors.`, ...(checks.routes ? [checks.routes] : []), ...checks.coverage);
      open.push(...checks.findings.map(({ label, detail }) => `${label}. ${detail}`), ...checks.skipped.map((reason) => `Skipped · ${reason}`));
      if (checks.moreFindings) open.push(`${checks.moreFindings} more findings appear in the project checks.`);
    } else if (observation?.verification) {
      verified.push(`Observed project verification · ${observation.verification.outcome?.replaceAll("_", " ") ?? "Outcome unavailable"} · ${observation.verification.blocking} blocking checks.`);
    }
    if (observation?.job) changed.push(`Reviewed the recorded ${observation.job.kind} job · ${observation.job.status}.`);
    if (comparison?.files.length) changed.push(`${comparison.files.length} source ${comparison.files.length === 1 ? "file" : "files"} changed between the captured revisions.`, ...comparison.files.slice(0, 14));
    if (comparison?.afterRevision !== undefined) changed.push(`Captured website revision ${comparison.afterRevision} for visual review.`);
    if (work.sourceKey?.startsWith(previewReviewPrefix) && job?.finishedAt) changed.push("Ran a read-only review of the website preview.");
    if (work.websiteBrief && job?.finishedAt) changed.push(job.status === "done" ? "Ran the requested website preview build." : `The website preview job ended with status ${job.status}.`);
    if (work.report?.retractedAt) changed.push("The internal report was retracted.");
    else if (work.report) changed.push("Saved an internal report in the Operator workspace.");
    if (work.report?.verifiedAt && !work.report.retractedAt) verified.push("Pixie confirmed the published report matched the approved draft.");
    if (work.reason) open.unshift(work.reason);
    if (work.status === "awaiting") open.unshift("Owner approval is pending.");
    else if (OPEN_WORK.includes(work.status)) open.unshift(work.status === "queued" ? "Waiting for the worker to start." : "Work is in progress.");
    if (work.status === "recommended" && work.websiteBrief) open.unshift("Implementation is pending activation and any required approval.");
    if (work.status === "recommended" && !work.websiteBrief) open.push("The recommendation is available for owner review.");
    if (!verified.length) verified.push("This task has no recorded verification result.");
    const plan = receiptPlanSchema.safeParse(decode(work.plan)).data;
    return {
      operator, project, status: work.status, origin: originText[work.origin] ?? work.origin, title: work.title,
      request: work.websiteBrief ?? work.title, decision: work.decisionReason, revisionNote: work.revisionNote,
      createdAt: work.createdAt, updatedAt: work.updatedAt, audit, comparison, changed, verified, open, links,
      plan, completedSteps: work.nextStep, approval: { status: work.approvalStatus, decidedAt: work.decidedAt, expiresAt: work.approvalUntil },
      job, goals: observation?.goals ?? [], observedAt: observation?.observedAt, analysisKind: analysis?.kind,
      verification: run && report ? {
        startedAt: run.startedAt, completedAt: run.completedAt, generation: run.generation, mode: report.mode,
        passed: run.passed, failed: run.failed, skipped: run.skipped, errored: run.errored,
        checks: report.checks, repairAttempts: report.repairAttempts,
      } : null,
      result: analysis || report ? null : work.draft ?? work.report?.body ?? null,
      recordId: run ? recordId : undefined,
    };
  });
}

export type WorkReceipt = NonNullable<Awaited<ReturnType<typeof getWorkReceipt>>>;
