import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";

import { LOCAL_AUTH, localUserId } from "@/lib/auth";
import prisma from "@/lib/db";
import type { Operator, OperatorWork, Prisma } from "@/generated/client";
import { localClock, operatorKinds, periodStart } from "../spec";

export type Tx = Prisma.TransactionClient;
export const DAY = 86_400_000;
export const SYSTEM = "pixe:operator-worker";
export const OPEN_WORK = ["queued", "working", "awaiting"];
export const RUNNABLE = ["shadow", "active"];

export function requireOperator(condition: unknown, message: string, code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" = "BAD_REQUEST"): asserts condition {
  if (!condition) throw new TRPCError({ code, message });
}

export function isOperatorAdmin(userId: string) {
  const configured = (process.env.PIXE_OPERATOR_ADMIN_IDS ?? "").split(",").map((id) => id.trim());
  return configured.includes(userId) || (LOCAL_AUTH && userId === localUserId());
}

export const ownedScope = (db: Tx, operator: Pick<Operator, "projectId" | "ownerId">) =>
  db.project.findFirst({
    where: { id: operator.projectId, userId: operator.ownerId },
    select: { id: true, name: true, mode: true, generation: true },
  });

export async function ownedOperator(db: Tx, id: string, userId: string) {
  const operator = await db.operator.findFirst({ where: { id, ownerId: userId } });
  requireOperator(operator, "Operator was not found.", "NOT_FOUND");
  return operator;
}

export const controlIds = ["all", ...operatorKinds] as const;

export async function stoppedByAdmin(db: Tx, kind: string) {
  return Boolean(await db.operatorControl.findFirst({ where: { id: { in: ["all", kind] }, stopped: true } }));
}

export function audit(
  db: Tx,
  operatorId: string,
  actor: string,
  event: string,
  now: Date,
  extra: Partial<Pick<Prisma.OperatorAuditUncheckedCreateInput, "target" | "policy" | "correlationId" | "detail" | "step" | "costPaise">> = {},
) {
  return db.operatorAudit.create({
    data: { operatorId, actor, event, createdAt: now, correlationId: extra.target ?? randomUUID(), ...extra },
  });
}

export function operatorTransaction<T>(id: string, callback: (db: Tx) => Promise<T>) {
  return prisma.$transaction(async (db) => {
    // Acquire the SQLite write lock before reading policy or checkpoints. A control
    // change and an action then commit in a defined order, including across processes.
    await db.$executeRaw`UPDATE "Operator" SET "id" = "id" WHERE "id" = ${id}`;
    return callback(db);
  }, { timeout: 8000 });
}

export async function cancelWebsiteJobs(db: Tx, operatorIds: string[], reason: string) {
  if (!operatorIds.length) return;
  const work = await db.operatorWork.findMany({
    where: { operatorId: { in: operatorIds }, status: { in: OPEN_WORK }, websiteJobId: { not: null } },
    select: { websiteJobId: true },
  });
  const ids = work.flatMap(({ websiteJobId }) => websiteJobId ? [websiteJobId] : []);
  if (!ids.length) return;
  await db.job.updateMany({
    where: { id: { in: ids }, status: "queued" },
    data: { status: "cancelled", stopRequested: true, finishedAt: new Date(), error: JSON.stringify({ message: reason, code: "CONFLICT" }) },
  });
  await db.job.updateMany({
    where: { id: { in: ids }, status: { in: ["running", "background"] } },
    data: { stopRequested: true },
  });
}

export async function closeOpenWork(db: Tx, operatorId: string, reason: string) {
  await cancelWebsiteJobs(db, [operatorId], reason);
  await db.operatorWork.updateMany({
    where: { operatorId, status: { in: OPEN_WORK }, approvalStatus: { in: ["pending", "approved"] } },
    data: { status: "cancelled", approvalStatus: "invalidated", reason },
  });
  await db.operatorWork.updateMany({
    where: { operatorId, status: { in: OPEN_WORK } },
    data: { status: "cancelled", reason },
  });
}

export async function suspendIfNeeded(db: Tx, operator: Operator, now: Date) {
  if (!["shadow", "active", "paused", "pending"].includes(operator.status)) return false;
  const reason = operator.expiresAt && operator.expiresAt <= now ? "Operator expired."
    : operator.reviewAt <= now ? "The recertification date passed."
      : LOCAL_AUTH && !await db.localProfile.findUnique({ where: { userId: operator.ownerId }, select: { id: true } }) ? "The owner profile was removed."
        : !await ownedScope(db, operator) ? "The owner lost access to the scoped project."
          : null;
  if (!reason) return false;
  await db.operator.update({
    where: { id: operator.id },
    data: { status: "suspended", resumeStatus: operator.resumeStatus ?? operator.status, pendingLevel: null },
  });
  await closeOpenWork(db, operator.id, reason);
  await audit(db, operator.id, SYSTEM, "suspended", now, { detail: reason, policy: "blocked" });
  return true;
}

export function stepCost() {
  const cost = Number(process.env.PIXE_OPERATOR_STEP_COST_PAISE ?? 0);
  return Number.isInteger(cost) && cost >= 0 && cost <= 1_000_000 ? cost : 0;
}

export async function stepLimit(db: Tx, operator: Operator, work: OperatorWork, unitPaise: number, remaining: number, now: Date, warn: boolean) {
  const sinceDay = periodStart(now, operator.timezone, "day");
  const sinceMonth = periodStart(now, operator.timezone, "month");
  const [actions, ledger] = await Promise.all([
    db.operatorAudit.count({ where: { operatorId: operator.id, step: { not: null }, createdAt: { gte: sinceDay, lte: now } } }),
    db.operatorAudit.aggregate({ where: { operatorId: operator.id, createdAt: { gte: sinceMonth, lte: now } }, _sum: { costPaise: true } }),
  ]);
  if (actions + remaining > operator.dailyActions) return "The daily action limit would be exceeded.";
  const projected = (ledger._sum.costPaise ?? 0) + unitPaise * remaining;
  if (projected > operator.monthlyPaise) return "The monthly spending limit would be exceeded.";
  const month = localClock(now, operator.timezone).month;
  if (warn && operator.monthlyPaise > 0 && projected >= operator.monthlyPaise * 0.8 &&
    !await db.operatorAudit.findFirst({ where: { operatorId: operator.id, event: "budget_warning", target: month } })) {
    await audit(db, operator.id, SYSTEM, "budget_warning", now, {
      target: month, correlationId: work.id, detail: "The next action brings spending to at least 80% of the monthly limit.",
    });
  }
  return null;
}

export async function expireApproval(db: Tx, work: OperatorWork, now: Date) {
  if (work.websiteJobId) await db.job.updateMany({
    where: { id: work.websiteJobId, status: "queued" },
    data: { status: "cancelled", finishedAt: now, stopRequested: true },
  });
  await db.operatorWork.update({
    where: { id: work.id }, data: { status: "expired", approvalStatus: "expired", reason: "The action approval expired." },
  });
  await audit(db, work.operatorId, SYSTEM, "approval_expired", now, { target: work.id, policy: "blocked" });
}

export async function escalateWork(db: Tx, work: OperatorWork, now: Date, reason: string, policy = "blocked") {
  await db.operatorWork.update({ where: { id: work.id }, data: { status: "escalated", reason, retryAt: null } });
  await audit(db, work.operatorId, SYSTEM, "escalated", now, { target: work.id, policy, detail: reason });
}
