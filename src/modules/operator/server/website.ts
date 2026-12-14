import { z } from "zod";

import type { Operator, OperatorWork } from "@/generated/client";
import { ACTIVE_STATUSES } from "@/lib/jobs";
import {
  audit, escalateWork, expireApproval, operatorTransaction, ownedScope, requireOperator,
  stepCost, stepLimit, stoppedByAdmin, SYSTEM, type Tx,
} from "./store";

const websitePlan = z.object({
  steps: z.tuple([z.literal("websiteBuild"), z.literal("websiteVerify")]),
  mode: z.enum(["shadow", "active"]),
  unitPaise: z.number().int().nonnegative(),
  baseGeneration: z.number().int().nonnegative(),
  automatic: z.boolean().optional(),
});
const checksSchema = z.object({
  checks: z.array(z.object({ id: z.string(), status: z.string() })),
});

function websiteFindings(report: string | null) {
  if (!report) return [];
  try {
    const { checks } = checksSchema.parse(JSON.parse(report));
    return checks.filter(({ id, status }) => status === "failed" && /^(?:links|forms|a11y):\/[\w/.-]*$/.test(id))
      .slice(0, 8).map(({ id }) => id);
  } catch {
    return [];
  }
}

export function websiteCapability(operator: Operator) {
  return (JSON.parse(operator.capabilities) as string[]).includes("buildWebsite");
}

function previewRequest(brief: string) {
  return [
    "Implement the authorized website request in this Pixie project’s preview. Verify the changed site in this workspace.",
    "Keep the work inside this project. Use the preview build tools. Preserve unrelated content and existing behavior.",
    "",
    brief,
  ].join("\n");
}

function authorizedWebsiteWork(operator: Operator, work: OperatorWork, plan: z.infer<typeof websitePlan>, now: Date) {
  return plan.automatic ? operator.autonomy === 4 :
    work.approvalStatus === "approved" && work.decidedBy === operator.ownerId && Boolean(work.approvalUntil && work.approvalUntil > now);
}

export async function runWebsiteCheckpoint(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const project = await ownedScope(db, operator);
  if (!websiteCapability(operator) || project?.mode !== "website" || operator.planDepth < 2) {
    await escalateWork(db, work, now, "The scoped Website project, website capability, and two plan steps are required.");
    return;
  }
  if (!work.plan) {
    const shadow = operator.status === "shadow";
    if (!shadow && (operator.status !== "active" || operator.autonomy < 2)) {
      await escalateWork(db, work, now, "Website changes require an active Operator at Level 2 or higher.");
      return;
    }
    const plan: z.infer<typeof websitePlan> = {
      steps: ["websiteBuild", "websiteVerify"], mode: shadow ? "shadow" : "active", unitPaise: stepCost(),
      baseGeneration: project.generation, automatic: !shadow && operator.autonomy === 4,
    };
    const limit = shadow ? null : await stepLimit(db, operator, work, plan.unitPaise, 2, now, false);
    if (limit) {
      await escalateWork(db, work, now, limit);
      return;
    }
    await db.operatorWork.update({
      where: { id: work.id },
      data: {
        plan: JSON.stringify(plan),
        status: shadow ? "recommended" : plan.automatic ? "working" : "awaiting",
        draft: shadow ? "Shadow recommendation: build and verify this website request in the scoped preview after activation and owner approval." : null,
        approvalStatus: shadow || plan.automatic ? null : "pending",
        approvalUntil: shadow || plan.automatic ? null : new Date(now.getTime() + 72 * 3600_000),
      },
    });
    await audit(db, operator.id, SYSTEM, shadow || plan.automatic ? "plan_checkpointed" : "approval_requested", now, {
      target: work.id, policy: shadow || plan.automatic ? "allowed" : "approval", detail: "Website preview build and verification.",
    });
    return;
  }

  const plan = websitePlan.parse(JSON.parse(work.plan));
  if (!work.websiteJobId) {
    if (!plan.automatic && (!work.approvalUntil || work.approvalUntil <= now)) {
      await expireApproval(db, work, now);
      return;
    }
    if (operator.status !== "active" || operator.autonomy < 2 || plan.mode !== "active" ||
      !authorizedWebsiteWork(operator, work, plan, now) || plan.baseGeneration !== project.generation) {
      await db.operatorWork.update({ where: { id: work.id }, data: { approvalStatus: "invalidated" } });
      await escalateWork(db, work, now, "The project or approval changed. Requeue the request for a fresh review.");
      return;
    }
    const limit = await stepLimit(db, operator, work, plan.unitPaise, 2, now, true);
    if (limit) {
      await escalateWork(db, work, now, limit);
      return;
    }
    const busy = await db.job.findFirst({ where: { projectId: project.id, status: { in: [...ACTIVE_STATUSES] } }, select: { id: true } });
    if (busy) return;
    const job = await db.job.create({
      data: {
        projectId: project.id, kind: "operator-website",
        payload: JSON.stringify({ operatorId: operator.id, workId: work.id }),
      },
    });
    await db.operatorWork.update({ where: { id: work.id }, data: { websiteJobId: job.id } });
    await audit(db, operator.id, SYSTEM, "website_queued", now, { target: work.id, detail: plan.automatic ? "Queued an autonomous preview build." : "Queued the approved website job." });
    return;
  }

  const job = await db.job.findUnique({ where: { id: work.websiteJobId } });
  if (job && ACTIVE_STATUSES.some((status) => status === job.status)) return;
  if (!job || job.status !== "done" || !job.startedAt || job.stopRequested || work.nextStep !== 1) {
    await escalateWork(db, work, now, "Pixie could not finish the approved website job. Review project activity before requeuing.");
    return;
  }
  if (project.generation !== plan.baseGeneration + 1) {
    await escalateWork(db, work, now, "A newer project revision has superseded this build. Review the current preview.");
    return;
  }
  const [run, quality] = await Promise.all([
    db.run.findFirst({
      where: { projectId: project.id, kind: "website", generation: project.generation, startedAt: { gte: job.startedAt } },
      select: { id: true, status: true },
    }),
    db.qualityRun.findFirst({
      where: { projectId: project.id, trigger: { in: ["build", "follow-up"] }, generation: project.generation, startedAt: { gte: job.startedAt } },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      select: { id: true, status: true, outcome: true, passed: true, blocking: true, report: true },
    }),
  ]);
  const findings = websiteFindings(quality?.report ?? null);
  const result = quality
    ? `Website verification ${quality.id}: ${quality.outcome ?? quality.status}. ${quality.passed} checks passed, ${quality.blocking} blocking findings.` +
      (findings.length ? ` Checks to address: ${findings.join(", ")}.` : "")
    : "Pixie did not record completed verification for this website revision.";
  const verified = run?.status === "completed" && quality?.status === "completed" && quality.blocking === 0 &&
    (quality.outcome === "verified" || quality.outcome === "verified_with_warnings");
  await db.operatorWork.update({
    where: { id: work.id },
    data: { status: verified ? "verified" : "escalated", nextStep: 2, draft: result, reason: verified ? null : "The website could not be verified. Review its checks in the project." },
  });
  await audit(db, operator.id, SYSTEM, verified ? "website_verified" : "escalated", now, {
    target: work.id, step: "websiteVerify", costPaise: plan.unitPaise, policy: verified ? "allowed" : "failed", detail: result,
  });
  if (!quality || !operator.proactive || work.origin === "self" || (quality.outcome !== "failed" && !findings.length)) return;
  const title = "Proposed repair for failed website checks";
  await db.operatorWork.create({
    data: {
      operatorId: operator.id, origin: "self", sourceKey: `website-repair:${quality.id}`, title, priority: 90,
      websiteBrief: [
        findings.length ? `Repair these checks in the current preview: ${findings.join(", ")}. Preserve working features and rerun verification.`
          : `Review the failed verification for the current preview and repair its ${quality.blocking} blocking findings. Keep working functionality and rerun the website checks.`,
        "Original requirements:",
        work.websiteBrief,
      ].join("\n").slice(0, 2400),
    },
  });
  await audit(db, operator.id, SYSTEM, "website_repair_proposed", now, { target: work.id, detail: title });
}

/** The worker takes a fresh policy and revision check at the transaction that starts the build. */
export function startApprovedWebsiteRun(input: { projectId: string; jobId: string; operatorId: string; workId: string }) {
  return operatorTransaction(input.operatorId, async (db) => {
    const now = new Date();
    const [operator, work, job] = await Promise.all([
      db.operator.findUnique({ where: { id: input.operatorId } }),
      db.operatorWork.findFirst({ where: { id: input.workId, operatorId: input.operatorId, websiteJobId: input.jobId } }),
      db.job.findUnique({ where: { id: input.jobId } }),
    ]);
    requireOperator(operator && work?.websiteBrief && work.plan && job?.kind === "operator-website" &&
      job.projectId === input.projectId && job.status === "running" && !job.stopRequested, "The website job has no valid Operator approval.");
    const plan = websitePlan.parse(JSON.parse(work.plan));
    const project = await ownedScope(db, operator);
    requireOperator(project?.id === input.projectId && project.mode === "website" && project.generation === plan.baseGeneration &&
      operator.status === "active" && operator.autonomy >= 2 && websiteCapability(operator) && operator.reviewAt > now &&
      (!operator.expiresAt || operator.expiresAt > now) && work.status === "working" && work.nextStep === 0 && plan.mode === "active" &&
      authorizedWebsiteWork(operator, work, plan, now) &&
      !await stoppedByAdmin(db, operator.kind), "The website approval, scope, or project revision changed before the build started.");
    const limit = await stepLimit(db, operator, work, plan.unitPaise, 2, now, true);
    requireOperator(!limit, limit ?? "The website budget is unavailable.");
    await db.project.update({ where: { id: project.id }, data: { generation: { increment: 1 } } });
    const run = await db.run.create({
      data: { projectId: project.id, kind: "website", generation: project.generation + 1, status: "running", stage: "Starting" },
    });
    const value = previewRequest(work.websiteBrief);
    await db.message.create({ data: { projectId: project.id, role: "USER", type: "RESULT", content: value } });
    await db.operatorWork.update({ where: { id: work.id }, data: { nextStep: 1 } });
    await audit(db, operator.id, `operator:${operator.id}`, "website_started", now, {
      target: work.id, step: "websiteBuild", costPaise: plan.unitPaise, policy: "allowed", detail: plan.automatic ? "Started the autonomous preview build." : "Started the approved preview build.",
    });
    return { runId: run.id, project: { mode: project.mode, userId: operator.ownerId }, value };
  });
}
