import { z } from "zod";

import type { Operator } from "@/generated/client";
import { LOCAL_AUTH } from "@/lib/auth";
import prisma from "@/lib/db";
import { PROJECT_REVIEW_CAPABILITIES, REPORT_ANALYSES, specSchema, type OperatorSpec } from "../spec";
import {
  audit, cancelWebsiteJobs, closeOpenWork, controlIds, DAY, isOperatorAdmin, operatorTransaction,
  ownedOperator, ownedScope, requireOperator, RUNNABLE, stoppedByAdmin, suspendIfNeeded, type Tx,
} from "./store";

const shadowDays = 14;
const level2Days = 28;
const reviewDays = 90;

async function checkDeployment(db: Tx, ownerId: string, spec: OperatorSpec, now: Date) {
  requireOperator(spec.successorId !== ownerId, "Choose a different account as the successor.");
  if (LOCAL_AUTH) {
    requireOperator(await db.localProfile.findUnique({ where: { userId: spec.successorId }, select: { id: true } }),
      "Choose an existing Pixie profile as the successor.");
  }
  const project = await ownedScope(db, { ownerId, projectId: spec.projectId });
  requireOperator(project, "Choose a project you own.", "FORBIDDEN");
  requireOperator(!spec.capabilities.includes("buildWebsite") || project.mode === "website",
    "Choose a Pixie Website project to enable website builds.");
  for (const capability of spec.capabilities) {
    if (capability in PROJECT_REVIEW_CAPABILITIES) {
      const review = PROJECT_REVIEW_CAPABILITIES[capability as keyof typeof PROJECT_REVIEW_CAPABILITIES];
      requireOperator(review.mode === project.mode && spec.autonomy >= 1 && (capability !== "previewWatch" || spec.planDepth >= 2),
        "Project reviews require a matching project, Level 1 or higher, and two plan steps for preview reviews.");
    }
  }
  requireOperator(spec.capabilities.includes("inspectProject"), "The Operator needs the project inspection capability.");
  requireOperator(!spec.capabilities.includes("publishReport") || spec.capabilities.includes("draftReport"),
    "Publishing requires the report drafting capability.");
  requireOperator(!REPORT_ANALYSES.some((capability) => spec.capabilities.includes(capability)) || spec.capabilities.includes("draftReport"),
    "Failure triage, release readiness, and goal pacing require report drafting.");
  requireOperator(spec.publishPolicy !== "auto" || spec.autonomy >= 3, "Automatic publication requires Level 3 or higher.");
  requireOperator(new Date(spec.reviewAt) > now && new Date(spec.reviewAt).getTime() <= now.getTime() + reviewDays * DAY,
    "Set a review date within the next 90 days.");
  requireOperator(!spec.expiresAt || new Date(spec.expiresAt) >= new Date(spec.reviewAt),
    "The expiry date must be on or after the review date.");
}

export function readSpec(operator: Operator): OperatorSpec {
  return specSchema.parse({
    ...operator,
    autonomy: operator.pendingLevel ?? operator.autonomy,
    capabilities: JSON.parse(operator.capabilities),
    goals: JSON.parse(operator.goals),
    reviewAt: operator.reviewAt.toISOString(),
    expiresAt: operator.expiresAt?.toISOString() ?? null,
    internalDataOnly: true,
  });
}

export async function saveDraft(ownerId: string, spec: OperatorSpec, id?: string) {
  const now = new Date();
  if (!LOCAL_AUTH) {
    const { clerkClient } = await import("@clerk/nextjs/server");
    const clerk = await clerkClient();
    const successor = await clerk.users.getUser(spec.successorId).catch(() => null);
    requireOperator(successor && !successor.banned && !successor.locked, "Choose an available Pixie account as the successor.");
  }
  const fields = {
    name: spec.name, avatar: spec.avatar, mission: spec.mission, kind: spec.kind, successorId: spec.successorId, projectId: spec.projectId,
    reviewAt: new Date(spec.reviewAt), expiresAt: spec.expiresAt ? new Date(spec.expiresAt) : null,
    rhythm: spec.rhythm, schedule: spec.schedule, timezone: spec.timezone, autonomy: spec.autonomy,
    capabilities: JSON.stringify([...new Set(spec.capabilities)]), goals: JSON.stringify(spec.goals),
    publishPolicy: spec.publishPolicy, monthlyPaise: spec.monthlyPaise, dailyActions: spec.dailyActions,
    planDepth: spec.planDepth, proactive: spec.proactive, weeklyReport: spec.weeklyReport,
  };
  const save = async (db: Tx) => {
    if (id) {
      const existing = await ownedOperator(db, id, ownerId);
      requireOperator(existing.status === "draft", "Only drafts can be edited.");
    }
    await checkDeployment(db, ownerId, spec, now);
    const operator = id
      ? await db.operator.update({ where: { id }, data: fields })
      : await db.operator.create({ data: { ...fields, ownerId } });
    await audit(db, operator.id, ownerId, id ? "draft_updated" : "draft_created", now);
    return { id: operator.id };
  };
  return id ? operatorTransaction(id, save) : prisma.$transaction(save);
}

async function startShadow(db: Tx, operator: Operator, now: Date, autonomy: number) {
  await db.operator.update({
    where: { id: operator.id },
    data: {
      status: "shadow", resumeStatus: null, pendingLevel: null, autonomy,
      shadowEndsAt: new Date(now.getTime() + shadowDays * DAY), level2Since: null,
      eventAt: now, eventId: "",
    },
  });
}

export async function deploy(userId: string, id: string, now = new Date()) {
  return operatorTransaction(id, async (db) => {
    const operator = await ownedOperator(db, id, userId);
    requireOperator(operator.status === "draft", "Only drafts can be deployed.");
    await checkDeployment(db, userId, readSpec(operator), now);
    requireOperator(!await stoppedByAdmin(db, operator.kind), "The platform stop is enabled.");
    if (operator.autonomy >= 3) {
      await db.operator.update({ where: { id }, data: { status: "pending", autonomy: 2, pendingLevel: operator.autonomy } });
      await audit(db, id, userId, "deployment_approval_requested", now, { detail: `Requested Level ${operator.autonomy}. Shadow starts at Level 2 after review.` });
    } else {
      await startShadow(db, operator, now, operator.autonomy);
      await audit(db, id, userId, "shadow_started", now);
    }
  });
}

export const controlSchema = z.object({
  id: z.string(),
  action: z.enum(["activate", "pause", "resume", "stop", "retire", "recertify", "autonomy", "beginReview", "release", "reassign"]),
  level: z.number().int().min(0).max(4).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export async function manageOperator(userId: string, input: z.infer<typeof controlSchema>, now = new Date()) {
  const { id, action, level, reason } = input;
  return operatorTransaction(id, async (db) => {
    const operator = await db.operator.findUnique({ where: { id } });
    requireOperator(operator, "Operator was not found.", "NOT_FOUND");
    const adminAction = action === "beginReview" || action === "release";
    const authorized = adminAction ? isOperatorAdmin(userId) : action === "reassign" ? operator.successorId === userId : operator.ownerId === userId;
    requireOperator(authorized, "Operator was not found.", "NOT_FOUND");

    if (action !== "stop" && action !== "retire" && await suspendIfNeeded(db, operator, now)) return { suspended: true };
    const { status, autonomy, resumeStatus } = operator;
    const promotion = action === "autonomy" && level !== undefined && level >= 3 && level > autonomy;
    switch (action) {
      case "activate":
        requireOperator(status === "shadow" && operator.shadowEndsAt && operator.shadowEndsAt <= now,
          "Activation opens after 14 days in Shadow.");
        requireOperator(!await stoppedByAdmin(db, operator.kind), "The platform stop is enabled.");
        await db.operator.update({ where: { id }, data: { status: "active", level2Since: autonomy === 2 ? now : null } });
        break;
      case "pause":
        requireOperator(RUNNABLE.includes(status), "Only running Operators can be paused.");
        await db.operator.update({ where: { id }, data: { status: "paused", resumeStatus: status } });
        break;
      case "resume":
        requireOperator(status === "paused" && resumeStatus && RUNNABLE.includes(resumeStatus), "Only paused Operators can resume.");
        requireOperator(!await stoppedByAdmin(db, operator.kind), "The platform stop is enabled.");
        await db.operator.update({
          where: { id },
          data: { status: resumeStatus, resumeStatus: null, level2Since: resumeStatus === "active" && autonomy === 2 ? now : null, pendingLevel: null },
        });
        break;
      case "stop":
        requireOperator(!["retired", "stopped", "underReview"].includes(status), "This Operator is already stopped.");
        requireOperator(reason, "Enter an incident reason.");
        await closeOpenWork(db, id, "Emergency stop froze this plan.");
        await db.operator.update({ where: { id }, data: { status: "stopped", pendingLevel: null, level2Since: null } });
        break;
      case "retire":
        requireOperator(status !== "retired", "This Operator is already retired.");
        await closeOpenWork(db, id, "The Operator was retired.");
        await db.operator.update({ where: { id }, data: { status: "retired", pendingLevel: null } });
        break;
      case "recertify": {
        requireOperator(["active", "shadow", "paused", "suspended"].includes(status), "This Operator cannot be recertified.");
        requireOperator(await ownedScope(db, operator), "Restore project access first.", "FORBIDDEN");
        requireOperator(!operator.expiresAt || operator.expiresAt > now, "This Operator has expired.");
        const reviewAt = new Date(Math.min(now.getTime() + reviewDays * DAY, operator.expiresAt?.getTime() ?? Infinity));
        if (status === "suspended") await startShadow(db, operator, now, Math.min(autonomy, 2));
        await db.operator.update({ where: { id }, data: { reviewAt } });
        break;
      }
      case "autonomy": {
        requireOperator(level !== undefined && level !== autonomy, "Choose a different autonomy level.");
        requireOperator(["shadow", "paused", "active"].includes(status), "This Operator cannot change autonomy.");
        if (promotion) {
          requireOperator(level === 4 ? status === "active" && autonomy === 3 :
            status === "active" && autonomy === 2 && operator.level2Since && now.getTime() - operator.level2Since.getTime() >= level2Days * DAY,
          level === 4 ? "Level 4 requires an active Level 3 Operator." : "Level 3 requires 28 active days at Level 2.");
          requireOperator(operator.pendingLevel === null, "The autonomy request is already pending.");
          const reviewed = await db.operatorWork.count({ where: { operatorId: id, shadowMatch: { not: null } } });
          const agreed = await db.operatorWork.count({ where: { operatorId: id, shadowMatch: true } });
          requireOperator(reviewed > 0 && agreed / reviewed >= 0.7, `Level ${level} requires at least 70% agreement on reviewed Shadow recommendations.`);
          await db.operator.update({ where: { id }, data: { pendingLevel: level } });
        } else {
          await closeOpenWork(db, id, "Autonomy changed. Queue a new evaluation to obtain a new plan.");
          await db.operator.update({
            where: { id },
            data: { autonomy: level, pendingLevel: null, level2Since: status === "active" && level === 2 ? now : null },
          });
        }
        break;
      }
      case "beginReview":
        requireOperator(status === "stopped", "Only an emergency-stopped Operator can enter incident review.");
        await db.operator.update({ where: { id }, data: { status: "underReview" } });
        break;
      case "release":
        requireOperator(status === "underReview" && reason, "Record a release reason after incident review.");
        await db.operator.update({ where: { id }, data: { status: "draft", autonomy: Math.min(autonomy, 2), resumeStatus: null } });
        break;
      case "reassign":
        requireOperator(status === "suspended", "Only suspended Operators can be reassigned.");
        requireOperator(await ownedScope(db, { ...operator, ownerId: userId }), "The named successor must own the scoped project.", "FORBIDDEN");
        await db.operator.update({
          where: { id }, data: { ownerId: userId, successorId: userId, status: "draft", autonomy: Math.min(autonomy, 2), resumeStatus: null },
        });
        break;
    }
    await audit(db, id, userId, promotion ? "autonomy_approval_requested" : action, now, {
      detail: level === undefined ? reason : `Requested autonomy level ${level} (previous level ${autonomy}).`,
    });
    return { suspended: false };
  });
}

export async function decideLevel(userId: string, id: string, approve: boolean, reason: string, now = new Date()) {
  requireOperator(isOperatorAdmin(userId), "Platform administrator access is required.", "FORBIDDEN");
  return operatorTransaction(id, async (db) => {
    const operator = await db.operator.findUnique({ where: { id } });
    const requested = operator?.pendingLevel;
    requireOperator(operator && (requested === 3 || requested === 4), "The request is no longer pending.", "CONFLICT");
    requireOperator(operator.ownerId !== userId, "Another administrator must review the owner's request.", "FORBIDDEN");
    if (await suspendIfNeeded(db, operator, now)) return;
    if (!approve) {
      await db.operator.update({ where: { id }, data: { pendingLevel: null, ...(operator.status === "pending" && { status: "draft" }) } });
    } else if (operator.status === "pending") {
      await checkDeployment(db, operator.ownerId, readSpec(operator), now);
      requireOperator(!await stoppedByAdmin(db, operator.kind), "The platform stop is enabled.");
      await startShadow(db, operator, now, 2);
    } else {
      requireOperator(operator.status === "active" && operator.autonomy === requested - 1, "Resume this Operator at the prerequisite level before reviewing its autonomy.");
      requireOperator(!await stoppedByAdmin(db, operator.kind), "The platform stop is enabled.");
      await closeOpenWork(db, id, "Autonomy changed. Queue a new evaluation to obtain a new plan.");
      await db.operator.update({ where: { id }, data: { autonomy: requested, pendingLevel: null } });
    }
    await audit(db, id, userId, approve ? "autonomy_approved" : "autonomy_rejected", now, { detail: reason });
  });
}

export async function setPlatformStop(userId: string, kind: typeof controlIds[number], stopped: boolean) {
  requireOperator(isOperatorAdmin(userId), "Platform administrator access is required.", "FORBIDDEN");
  return prisma.$transaction(async (db) => {
    await db.operatorControl.upsert({ where: { id: kind }, create: { id: kind, stopped, actor: userId }, update: { stopped, actor: userId } });
    const affected = await db.operator.findMany({ where: kind === "all" ? {} : { kind }, select: { id: true } });
    if (stopped) await cancelWebsiteJobs(db, affected.map(({ id }) => id), "The platform stop cancelled the website job.");
    await db.operatorAudit.createMany({
      data: affected.map(({ id }) => ({
        operatorId: id, actor: userId, event: stopped ? "platform_stop" : "platform_release",
        correlationId: `platform:${kind}`, detail: `Scope: ${kind}`,
      })),
    });
  });
}
