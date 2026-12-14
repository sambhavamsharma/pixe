import { z } from "zod";

import type { Operator, OperatorWork } from "@/generated/client";
import { IS_LOCAL_SANDBOX, workspaceIsSeeded } from "@/inngest/sandbox";
import { ACTIVE_STATUSES } from "@/lib/jobs";
import { previewReviewPrefix } from "../spec";
import { enabledFor } from "./project-review";
import { audit, escalateWork, ownedScope, stepCost, stepLimit, SYSTEM, type Tx } from "./store";

const reviewPlan = z.object({
  steps: z.tuple([z.literal("previewReview"), z.literal("previewSummary")]),
  mode: z.enum(["shadow", "active"]),
  unitPaise: z.number().int().nonnegative(),
  generation: z.number().int().nonnegative(),
});

const checkResults = z.object({ checks: z.array(z.object({ status: z.string(), message: z.string() })) });

export async function runPreviewReview(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const project = await ownedScope(db, operator);
  if (!project || project.mode !== "website" || operator.planDepth < 2 || !IS_LOCAL_SANDBOX || !await workspaceIsSeeded(project.id)) {
    await escalateWork(db, work, now, "This review needs an existing local Website preview and a two-step plan.");
    return;
  }
  if (!work.websiteJobId) {
    if (work.sourceKey?.startsWith(`${previewReviewPrefix}revision:`)) {
      if (!operator.proactive || !enabledFor(operator, "previewWatch")) return escalateWork(db, work, now, "Proactive preview reviews are disabled.");
      if (work.sourceKey !== `${previewReviewPrefix}revision:${project.generation}`) return escalateWork(db, work, now, "A newer website revision arrived before this review started.");
    }
    const busy = await db.job.findFirst({ where: { projectId: project.id, status: { in: [...ACTIVE_STATUSES] } }, select: { id: true } });
    if (busy) return;
    const plan: z.infer<typeof reviewPlan> = {
      steps: ["previewReview", "previewSummary"], mode: operator.status === "shadow" ? "shadow" : "active",
      unitPaise: stepCost(), generation: project.generation,
    };
    const limit = await stepLimit(db, operator, work, plan.unitPaise, 2, now, true);
    if (limit) return escalateWork(db, work, now, limit);
    const job = await db.job.create({ data: { projectId: project.id, kind: "quality", payload: JSON.stringify({ kind: "verify" }) } });
    await db.operatorWork.update({ where: { id: work.id }, data: { websiteJobId: job.id, plan: JSON.stringify(plan), status: "working" } });
    await audit(db, operator.id, SYSTEM, "preview_review_started", now, { target: work.id, step: "previewReview", costPaise: plan.unitPaise, policy: "allowed" });
    return;
  }

  const plan = reviewPlan.parse(JSON.parse(work.plan!));
  const job = await db.job.findFirst({ where: { id: work.websiteJobId, projectId: project.id }, select: { id: true, status: true, startedAt: true, stopRequested: true } });
  if (job && ACTIVE_STATUSES.some((status) => status === job.status)) return;
  if (job?.status !== "done" || job.stopRequested || !job.startedAt || project.generation !== plan.generation) {
    await escalateWork(db, work, now, "Pixie could not finish the preview review for this revision. Check the project activity and requeue it.");
    return;
  }
  const review = await db.qualityRun.findFirst({
    where: { projectId: project.id, generation: plan.generation, trigger: "manual", startedAt: { gte: job.startedAt } },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
  });
  if (!review || review.status !== "completed") {
    await escalateWork(db, work, now, review?.error || "No completed verification was recorded for this job.");
    return;
  }
  if (work.nextStep === 0) {
    await db.operatorWork.update({ where: { id: work.id }, data: { nextStep: 1 } });
    return;
  }
  const result = checkResults.safeParse(JSON.parse(review.report ?? "null"));
  const findings = result.success ? result.data.checks.filter(({ status }) => status === "failed" || status === "error").slice(0, 6) : [];
  const passed = review.outcome === "verified" || review.outcome === "verified_with_warnings";
  const summary = [
    `${project.name} | Preview revision ${review.generation}`,
    `Outcome: ${review.outcome?.replaceAll("_", " ") ?? "unclassified"}`,
    `Checks: ${review.passed} passed, ${review.failed} failed, ${review.blocking} blocking, ${review.warnings} warnings, ${review.skipped} skipped, ${review.errored} errors.`,
    ...findings.map(({ message }) => `Finding: ${message.split("\n")[0].slice(0, 250)}`),
    `Verification record: ${review.id}`,
    `Project job: ${job.id}`,
  ].join("\n");
  await db.operatorWork.update({ where: { id: work.id }, data: { status: passed ? "verified" : "escalated", nextStep: 2, draft: summary } });
  await audit(db, operator.id, SYSTEM, "preview_review_summarized", now, { target: work.id, step: "previewSummary", costPaise: plan.unitPaise, policy: passed ? "allowed" : "failed" });
}
