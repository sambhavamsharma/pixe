import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { Operator, OperatorWork, Prisma } from "@/generated/client";
import prisma from "@/lib/db";
import { IS_LOCAL_SANDBOX, workspaceIsSeeded } from "@/inngest/sandbox";
import { goalsSchema, localClock, periodStart, previewReviewPrefix, PROJECT_REVIEW_CAPABILITIES, projectPaceMetrics, scheduleDue, WEBSITE_STEP_LABELS, type Goal } from "../spec";
import { draftReport, observationSchema, readReportEvidence } from "./report";
import {
  audit, DAY, escalateWork as escalate, expireApproval, operatorTransaction, OPEN_WORK, ownedOperator, ownedScope, requireOperator,
  RUNNABLE, stepCost, stepLimit, stoppedByAdmin, suspendIfNeeded, SYSTEM, type Tx,
} from "./store";
import { runWebsiteCheckpoint, websiteCapability } from "./website";
import { runPreviewReview } from "./preview-review";
import { enabledFor, proactiveReview, projectReviewPrefix, projectReviewSteps, runProjectReview } from "./project-review";

const steps = z.enum(["inspect", "draft", "publish", "verify"]);
const planSchema = z.object({ steps: z.array(steps).min(1).max(4), mode: z.enum(["shadow", "active"]), unitPaise: z.number() });
type Step = z.infer<typeof steps>;
type Plan = z.infer<typeof planSchema>;
const approvalHours = 72;

export const stepLabels = {
  inspect: "Inspect project signals",
  draft: "Prepare evidence-linked report",
  publish: "Publish internally",
  verify: "Verify the published record",
  ...WEBSITE_STEP_LABELS,
  ...projectReviewSteps,
} as const;
export type OperatorStep = keyof typeof stepLabels;

export function availableSteps(operator: Operator): Step[] {
  const capabilities: string[] = JSON.parse(operator.capabilities);
  if (!capabilities.includes("inspectProject")) return [];
  const plan: Step[] = ["inspect"];
  if (operator.autonomy >= 1 && capabilities.includes("draftReport")) plan.push("draft");
  if (plan.includes("draft") && operator.status === "active" && operator.autonomy >= 2 &&
    capabilities.includes("publishReport") && operator.publishPolicy !== "blocked") plan.push("publish", "verify");
  return plan;
}

export async function progress(db: Tx, operator: Operator, now: Date) {
  const month = { gte: periodStart(now, operator.timezone, "month"), lte: now };
  const { projectId, id: operatorId } = operator;
  const goals = goalsSchema.parse(JSON.parse(operator.goals));
  const completed = { projectId, status: "completed", completedAt: month };
  const counters: Record<Goal["metric"], () => Promise<number>> = {
    completedJobs: () => db.job.count({ where: { projectId, status: "done", finishedAt: month } }),
    verificationRuns: () => db.qualityRun.count({ where: completed }),
    passedVerifications: () => db.qualityRun.count({ where: { ...completed, blocking: 0, outcome: { in: ["verified", "verified_with_warnings"] } } }),
    completedWebsiteBuilds: () => db.run.count({ where: { ...completed, kind: "website" } }),
    verifiedReports: () => db.operatorReport.count({ where: { work: { operatorId }, verifiedAt: month, retractedAt: null } }),
    reviewedRecommendations: () => db.operatorWork.count({ where: { operatorId, shadowMatch: { not: null }, decidedAt: month } }),
    matchedRecommendations: () => db.operatorWork.count({ where: { operatorId, shadowMatch: true, decidedAt: month } }),
    approvedActions: () => db.operatorAudit.count({ where: { operatorId, event: { in: ["approve", "website_approved"] }, createdAt: month } }),
  };
  const [counts, ledger] = await Promise.all([
    Promise.all([...new Set(goals.map(({ metric }) => metric))].map(async (metric) => [metric, await counters[metric]()] as const)),
    db.operatorAudit.aggregate({ where: { operatorId, createdAt: month }, _sum: { costPaise: true } }),
  ]);
  const values = new Map(counts);
  return {
    goals: goals.map((goal) => ({
      ...goal,
      value: values.get(goal.metric) ?? 0,
      verification: goal.metric === "reviewedRecommendations" || goal.metric === "matchedRecommendations" || goal.metric === "approvedActions" ? "owner" as const : "system" as const,
    })),
    costPaise: ledger._sum.costPaise ?? 0,
  };
}

async function createWork(
  db: Tx, operator: Operator, data: Pick<Prisma.OperatorWorkUncheckedCreateInput, "origin" | "title" | "priority" | "sourceKey" | "sourceRef" | "revisionNote" | "websiteBrief">,
  actor: string, now: Date,
) {
  const work = await db.operatorWork.create({ data: { operatorId: operator.id, createdAt: now, ...data } });
  await audit(db, operator.id, actor, "work_queued", now, { target: work.id, detail: data.origin });
  return work;
}

export async function enqueueUserWork(userId: string, id: string, title: string | undefined, priority: number, websiteBrief?: string, verifyPreview = false, review?: "researchReview" | "gitReview") {
  return operatorTransaction(id, async (db) => {
    const now = new Date();
    const operator = await ownedOperator(db, id, userId);
    if (await suspendIfNeeded(db, operator, now)) return { suspended: true };
    requireOperator(RUNNABLE.includes(operator.status) || operator.status === "paused", "Deploy the Operator before assigning work.");
    if (websiteBrief || verifyPreview) {
      const project = await ownedScope(db, operator);
      requireOperator(project?.mode === "website", "Choose a scoped Website project.");
      if (websiteBrief) requireOperator(websiteCapability(operator), "Enable the website capability for this scoped Website project.");
    }
    if (review) {
      const project = await ownedScope(db, operator);
      requireOperator(project?.mode === PROJECT_REVIEW_CAPABILITIES[review].mode && enabledFor(operator, review) && operator.autonomy >= 1,
        "Enable the matching read-only review capability for this project at Level 1 or higher.");
    }
    await createWork(db, operator, {
      title: title ?? (verifyPreview ? "Verify the website preview and summarize it in PDF" : review === "researchReview" ? "Review project research evidence" : review === "gitReview" ? "Review the latest Git change" : "Evaluate monthly goals"),
      priority, origin: "user", websiteBrief, sourceKey: verifyPreview ? `${previewReviewPrefix}${randomUUID()}` : review ? `${projectReviewPrefix}${review}:manual:${randomUUID()}` : undefined,
    }, userId, now);
    return { suspended: false };
  });
}

export const workActionSchema = z.object({
  id: z.string(),
  workId: z.string(),
  action: z.enum(["prioritize", "dismiss", "approve", "reject", "requestChanges", "agree", "disagree", "retry", "retract"]),
  priority: z.number().int().min(0).max(100).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export async function changeWork(userId: string, input: z.infer<typeof workActionSchema>, now = new Date()) {
  return operatorTransaction(input.id, async (db) => {
    const operator = await ownedOperator(db, input.id, userId);
    const work = await db.operatorWork.findFirst({ where: { id: input.workId, operatorId: operator.id } });
    requireOperator(work, "Work item was not found.", "NOT_FOUND");
    if (await suspendIfNeeded(db, operator, now)) return;
    requireOperator(await ownedScope(db, operator), "Project access is required to change scoped work.", "FORBIDDEN");
    const { action, priority, reason } = input;
    const where = { id: work.id };
    switch (action) {
      case "prioritize":
        requireOperator(OPEN_WORK.includes(work.status) && priority !== undefined, "Enter a priority for an open item.");
        await db.operatorWork.update({ where, data: { priority } });
        break;
      case "dismiss":
        requireOperator(OPEN_WORK.includes(work.status) && reason && !work.websiteJobId &&
          !await db.operatorReport.findUnique({ where: { workId: work.id } }),
          "Enter a reason for dismissing work before it starts publication or a website build.");
        await db.operatorWork.update({
          where, data: { status: "dismissed", reason, approvalStatus: work.approvalStatus ? "invalidated" : null },
        });
        if (operator.status !== "stopped" && operator.status !== "underReview") {
          await db.operatorMemory.create({
            data: {
              operatorId: operator.id, kind: "inference", status: "pending", confidence: 50,
              content: reason, provenance: `work:${work.id}`, sensitivity: "internal", expiresAt: new Date(now.getTime() + 90 * DAY),
            },
          });
        }
        break;
      case "agree":
      case "disagree":
        requireOperator(work.status === "recommended" && work.shadowMatch === null && work.plan &&
          planSchema.pick({ mode: true }).parse(JSON.parse(work.plan)).mode === "shadow",
          "Only unreviewed Shadow recommendations accept feedback.");
        await db.operatorWork.update({ where, data: { shadowMatch: action === "agree", decidedAt: now, decidedBy: userId, decisionReason: reason } });
        break;
      case "retry":
        requireOperator(["escalated", "expired", "rejected", "cancelled"].includes(work.status) ||
          Boolean(work.websiteBrief && work.status === "recommended" && operator.status === "active"),
          "Only closed work can be put back in the queue.");
        requireOperator(RUNNABLE.includes(operator.status) || operator.status === "paused", "The Operator must be running or paused.");
        requireOperator(!await db.operatorReport.findUnique({ where: { workId: work.id } }), "This item already published a report.");
        await createWork(db, operator, {
          origin: "user", title: work.title, priority: work.priority, sourceRef: work.sourceRef,
          revisionNote: reason ?? work.revisionNote ?? work.decisionReason, websiteBrief: work.websiteBrief,
          sourceKey: work.sourceKey?.startsWith(previewReviewPrefix) ? `${previewReviewPrefix}${randomUUID()}` : work.sourceKey?.startsWith(projectReviewPrefix)
            ? `${projectReviewPrefix}${work.sourceKey.split(":")[1]}:manual:${randomUUID()}` : undefined,
        }, userId, now);
        break;
      case "retract": {
        requireOperator(reason, "Enter a reason for retracting the report.");
        const report = await db.operatorReport.updateMany({ where: { workId: work.id, retractedAt: null }, data: { retractedAt: now } });
        requireOperator(report.count === 1, "This report is no longer published.");
        await db.operatorWork.update({ where, data: { status: "retracted", reason } });
        break;
      }
      default: {
        requireOperator(work.status === "awaiting" && work.approvalStatus === "pending",
          "The approval is no longer pending.", "CONFLICT");
        if (!work.approvalUntil || work.approvalUntil <= now) {
          await expireApproval(db, work, now);
          return;
        }
        requireOperator(action === "approve" || reason, "Enter a reason for this decision.");
        requireOperator(action !== "approve" || (operator.status === "active" && !await stoppedByAdmin(db, operator.kind)),
          "Resume the Operator before approving work.");
        const approvalStatus = action === "approve" ? "approved" : action === "reject" ? "rejected" : "changesRequested";
        await db.operatorWork.update({
          where, data: {
            status: action === "approve" ? "working" : approvalStatus,
            approvalStatus, decidedAt: now, decidedBy: userId, decisionReason: reason,
          },
        });
        if (action === "requestChanges") {
          await createWork(db, operator, {
            origin: "user", title: `Revised: ${work.title.replace(/^(Revised: )+/, "")}`,
            priority: work.priority, revisionNote: reason, sourceRef: work.sourceRef,
            websiteBrief: work.websiteBrief ? `Owner revision: ${reason}\n\nOriginal request:\n${work.websiteBrief}`.slice(0, 2400) : null,
            sourceKey: `revision:${work.id}`,
          }, userId, now);
        }
      }
    }
    const event = work.websiteBrief && action === "approve" ? "website_approved" : action;
    await audit(db, operator.id, userId, event, now, { target: work.id, detail: reason ?? (priority === undefined ? undefined : String(priority)) });
  });
}

async function addTriggeredWork(db: Tx, operator: Operator, now: Date) {
  const clock = localClock(now, operator.timezone);
  const changes: Prisma.OperatorUpdateInput = {};
  if (operator.rhythm.includes("schedule") && operator.scheduleKey !== clock.day && scheduleDue(clock, operator.schedule)) {
    await createWork(db, operator, { priority: 45, origin: "schedule", title: "Scheduled goal evaluation", sourceKey: `schedule:${clock.day}` }, SYSTEM, now);
    changes.scheduleKey = clock.day;
  }
  if (operator.weeklyReport && operator.weeklyKey !== clock.day && scheduleDue(clock, "08:00@1")) {
    await createWork(db, operator, { priority: 55, origin: "schedule", title: "Weekly Operator outcome report", sourceKey: `weekly:${clock.day}` }, SYSTEM, now);
    changes.weeklyKey = clock.day;
  }
  if (operator.rhythm.includes("event") && operator.eventAt) {
    const jobs = await db.job.findMany({
      where: {
        projectId: operator.projectId, kind: { not: "operator-website" }, status: { in: ["done", "failed"] }, finishedAt: { lte: now },
        OR: [{ finishedAt: { gt: operator.eventAt } }, { finishedAt: operator.eventAt, id: { gt: operator.eventId ?? "" } }],
      },
      orderBy: [{ finishedAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, finishedAt: true },
      take: 12,
    });
    const ownJobs = jobs.length ? new Set((await db.operatorWork.findMany({
      where: { operatorId: operator.id, websiteJobId: { in: jobs.map(({ id }) => id) } }, select: { websiteJobId: true },
    })).map(({ websiteJobId }) => websiteJobId)) : new Set<string>();
    let observed = 0;
    for (const job of jobs) {
      if (!ownJobs.has(job.id)) {
        await createWork(db, operator, {
          origin: "event", title: job.status === "failed" ? "Review a failed Pixie job" : "Review a completed Pixie job",
          priority: job.status === "failed" ? 85 : 50, sourceKey: `job:${job.id}`, sourceRef: job.id,
        }, SYSTEM, now);
        observed++;
      }
      changes.eventAt = job.finishedAt;
      changes.eventId = job.id;
    }
    if (observed) await audit(db, operator.id, SYSTEM, "project_events_observed", now, {
      target: operator.projectId, policy: "allowed", detail: `${observed} scoped job completions`,
    });
  }
  if (operator.proactive && operator.proactiveKey !== clock.day && scheduleDue(clock, "12:00")) {
    const data = await progress(db, operator, now);
    const localDate = new Date(`${clock.day}T00:00:00Z`);
    const daysInMonth = new Date(Date.UTC(localDate.getUTCFullYear(), localDate.getUTCMonth() + 1, 0)).getUTCDate();
    const behind = data.goals.some((goal) => projectPaceMetrics.some((metric) => metric === goal.metric) &&
      (goal.value ?? 0) / goal.target < localDate.getUTCDate() / daysInMonth);
    if (behind) {
      await createWork(db, operator, {
        origin: "self", title: "Review project goals falling behind pace", priority: 65, sourceKey: `self:${clock.day}`,
      }, SYSTEM, now);
    }
    await audit(db, operator.id, SYSTEM, "goal_signals_evaluated", now, { target: operator.projectId, policy: "allowed" });
    changes.proactiveKey = clock.day;
  }
  if (operator.proactive && operator.autonomy >= 1) {
    const project = await ownedScope(db, operator);
    if (project) {
      const review = await proactiveReview(db, operator, project.mode, now);
      if (review) await createWork(db, operator, review, SYSTEM, now);
      if (project.mode === "website" && enabledFor(operator, "previewWatch") && operator.planDepth >= 2 && IS_LOCAL_SANDBOX) {
        const sourceKey = `${previewReviewPrefix}revision:${project.generation}`;
        const exists = await db.operatorWork.findFirst({ where: { operatorId: operator.id, OR: [{ sourceKey }, { sourceKey: { startsWith: previewReviewPrefix }, status: { in: OPEN_WORK } }] }, select: { id: true } });
        if (!exists && await workspaceIsSeeded(project.id)) {
          await createWork(db, operator, { sourceKey, origin: "self", title: `Verify website revision ${project.generation}`, priority: 72 }, SYSTEM, now);
        }
      }
    }
  }
  if (Object.keys(changes).length) await db.operator.update({ where: { id: operator.id }, data: changes });
}

async function inspectProject(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const [data, source] = await Promise.all([
    progress(db, operator, now),
    readReportEvidence(db, operator, work, now),
  ]);
  return { goals: data.goals, ...source, projectId: operator.projectId, observedAt: now.toISOString() };
}

async function publicationEvidenceError(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const observation = observationSchema.parse(JSON.parse(work.observation!));
  if (!work.draft || observation.projectId !== operator.projectId) return "The plan lacks evidence for the current project.";
  if (!observation.job && !observation.verification) return "A completed project job or verification is required before publication.";
  if (!observation.evidence) return "This draft predates evidence versioning. Requeue it to collect fresh evidence.";
  const current = await readReportEvidence(db, operator, work, now);
  if (observation.evidence.fingerprint !== current.evidence.fingerprint) {
    return "Project evidence changed after planning. Requeue this item for a new review.";
  }
  return null;
}

async function runCheckpoint(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  if (work.sourceKey?.startsWith(projectReviewPrefix)) return runProjectReview(db, operator, work, now);
  if (work.sourceKey?.startsWith(previewReviewPrefix)) return runPreviewReview(db, operator, work, now);
  if (work.websiteBrief) return runWebsiteCheckpoint(db, operator, work, now);
  if (!work.plan) {
    const available = availableSteps(operator);
    if (available.length === 0 || available.length > operator.planDepth) {
      await escalate(db, work, now, "Bound capabilities or the plan depth limit prevent this plan.");
      return;
    }
    const plan: Plan = { steps: available, mode: operator.status === "shadow" ? "shadow" : "active", unitPaise: stepCost() };
    await db.operatorWork.update({ where: { id: work.id }, data: { plan: JSON.stringify(plan), status: "working" } });
    await audit(db, operator.id, SYSTEM, "plan_checkpointed", now, {
      target: work.id, detail: `${available.length} steps, estimated ${available.length * plan.unitPaise} paise.`,
    });
    return;
  }

  const plan = planSchema.parse(JSON.parse(work.plan));
  const step = plan.steps[work.nextStep];
  if (!step || !availableSteps(operator).includes(step) || (plan.mode === "shadow" && step === "publish")) {
    await escalate(db, work, now, "The current policy does not permit this plan step.");
    return;
  }
  const gated = step === "publish" && (operator.autonomy < 3 || operator.publishPolicy !== "auto");
  const limit = await stepLimit(db, operator, work, plan.unitPaise, step === "publish" ? 2 : 1, now, !gated || work.approvalStatus === "approved");
  if (limit) {
    await escalate(db, work, now, limit);
    return;
  }
  if (step === "publish") {
    const evidenceError = await publicationEvidenceError(db, operator, work, now);
    if (evidenceError) {
      if (work.approvalStatus === "approved") await db.operatorWork.update({
        where: { id: work.id }, data: { approvalStatus: "invalidated" },
      });
      await escalate(db, work, now, evidenceError);
      return;
    }
  }
  if (gated) {
    if (!work.approvalStatus) {
      await db.operatorWork.update({
        where: { id: work.id }, data: {
          status: "awaiting", approvalStatus: "pending", approvalUntil: new Date(now.getTime() + approvalHours * 3600_000),
        },
      });
      await audit(db, operator.id, SYSTEM, "approval_requested", now, { target: work.id, policy: "approval" });
      return;
    }
    if (work.approvalStatus !== "approved" || work.decidedBy !== operator.ownerId) {
      await escalate(db, work, now, "Publication requires approval from the owner of the scoped project.");
      return;
    }
    if (!work.approvalUntil || work.approvalUntil <= now) {
      await expireApproval(db, work, now);
      return;
    }
  }
  const last = work.nextStep === plan.steps.length - 1;
  const data: Prisma.OperatorWorkUpdateInput = { attempts: 0, retryAt: null, nextStep: { increment: 1 } };
  switch (step) {
    case "inspect": {
      const observation = await inspectProject(db, operator, work, now);
      data.observation = JSON.stringify(observation);
      if (work.sourceRef && !observation.job) {
        await escalate(db, work, now, "The job that triggered this work is unavailable.");
        return;
      }
      if (last) data.status = "observed";
      break;
    }
    case "draft":
      data.draft = await draftReport(db, operator, work, now);
      if (last) data.status = "recommended";
      break;
    case "publish": {
      await db.operatorReport.upsert({
        where: { workId: work.id }, update: {},
        create: { workId: work.id, projectId: operator.projectId, body: work.draft!, createdAt: now },
      });
      break;
    }
    case "verify": {
      const report = await db.operatorReport.findUnique({ where: { workId: work.id } });
      if (!report || report.retractedAt || report.projectId !== operator.projectId || report.body !== work.draft) {
        await escalate(db, work, now, "The published record did not match the approved draft.");
        return;
      }
      await db.operatorReport.update({ where: { workId: work.id }, data: { verifiedAt: now } });
      await db.operatorMemory.create({
        data: {
          operatorId: operator.id, kind: "episodic", status: "verified", confidence: 100,
          content: "Pixie published and verified an internal report.", provenance: `work:${work.id}`,
          sensitivity: "internal", expiresAt: new Date(now.getTime() + 30 * DAY),
        },
      });
      data.status = "verified";
      break;
    }
  }
  await db.operatorWork.update({ where: { id: work.id }, data });
  await audit(db, operator.id, `operator:${operator.id}`, "step_completed", now, {
    target: work.id, step, policy: "allowed", costPaise: plan.unitPaise, detail: stepLabels[step],
  });
}

export async function runOperatorTick(at?: Date) {
  const operators = await prisma.operator.findMany({
    where: { status: { in: [...RUNNABLE, "paused", "pending"] } }, select: { id: true },
  });
  for (const { id } of operators) {
    const now = at ?? new Date();
    let checkpoint: { id: string; nextStep: number } | undefined;
    try {
      await operatorTransaction(id, async (db) => {
        const operator = await db.operator.findUnique({ where: { id } });
        if (!operator || await suspendIfNeeded(db, operator, now)) return;
        const expired = await db.operatorWork.findMany({
          where: { operatorId: id, approvalUntil: { lte: now }, report: null, OR: [
            { status: "awaiting", approvalStatus: "pending" },
            { status: "working", approvalStatus: "approved", OR: [{ websiteBrief: null }, { nextStep: 0 }] },
          ] },
        });
        for (const work of expired) await expireApproval(db, work, now);
        if (!RUNNABLE.includes(operator.status) || await stoppedByAdmin(db, operator.kind)) return;
        await addTriggeredWork(db, operator, now);
        const stale = await db.operatorWork.findMany({
          where: { operatorId: id, status: "queued", createdAt: { lte: new Date(now.getTime() - 2 * DAY) } }, take: 20,
        });
        for (const work of stale) await escalate(db, work, now, "This item was queued for more than 48 hours.");
        const eligible = { operatorId: id, OR: [{ retryAt: null }, { retryAt: { lte: now } }] };
        const orderBy = [{ priority: "desc" }, { createdAt: "asc" }] as const;
        const work = await db.operatorWork.findFirst({ where: { ...eligible, status: "working" }, orderBy: [...orderBy] }) ??
          await db.operatorWork.findFirst({ where: { ...eligible, status: "queued" }, orderBy: [...orderBy] });
        if (work) {
          checkpoint = { id: work.id, nextStep: work.nextStep };
          await runCheckpoint(db, operator, work, now);
        }
      });
    } catch (error) {
      if (!checkpoint || (error instanceof Error && "code" in error && ["P1008", "P2028", "P2034"].includes(String(error.code)))) {
        console.warn("[operator] Tick will retry:", error instanceof Error ? error.message : error);
        continue;
      }
      const failed = checkpoint;
      try {
        await operatorTransaction(id, async (db) => {
          const work = await db.operatorWork.findFirst({
            where: { ...failed, status: { in: ["queued", "working"] } },
          });
          if (!work) return;
          if (work.attempts >= 2) await escalate(db, work, now, "The checkpoint failed after three attempts.", "failed");
          else {
            await db.operatorWork.update({
              where: { id: work.id }, data: {
                attempts: { increment: 1 }, retryAt: new Date(now.getTime() + (2 ** work.attempts) * 5000),
              },
            });
          }
        });
      } catch (retryError) {
        console.warn("[operator] Could not record a failed checkpoint:", retryError instanceof Error ? retryError.message : retryError);
      }
    }
  }
}

