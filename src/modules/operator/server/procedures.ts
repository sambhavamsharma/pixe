import { z } from "zod";

import { LOCAL_AUTH } from "@/lib/auth";
import prisma from "@/lib/db";
import { localOnlyViolation } from "@/lib/model-policy";
import { resolveProviderConfig } from "@/lib/providers";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";
import { avatarSchema, draftFromMission, goalsSchema, METRICS, operatorNameSchema, PROJECT_REVIEW_CAPABILITIES, projectReviewCapability, specSchema, type ProjectReviewCapability } from "../spec";
import { controlSchema, decideLevel, deploy, manageOperator, readSpec, saveDraft, setPlatformStop } from "./lifecycle";
import { observationSchema } from "./report";
import { enabledFor, latestProjectSignal } from "./project-review";
import { availableSteps, changeWork, enqueueUserWork, progress, stepLabels, workActionSchema, type OperatorStep } from "./runtime";
import { audit, controlIds, DAY, isOperatorAdmin, OPEN_WORK, operatorTransaction, ownedOperator, ownedScope, requireOperator, stepCost, stoppedByAdmin, suspendIfNeeded } from "./store";

const idSchema = z.string().min(1).max(160);
const selector = z.object({ id: idSchema });
const proposalSchema = z.object({ name: specSchema.shape.name, mission: specSchema.shape.mission, goals: goalsSchema });

const memorySchema = z.object({
  id: idSchema,
  memoryId: idSchema.optional(),
  action: z.enum(["add", "edit", "promote", "forget"]),
  content: z.string().trim().min(1).max(1000).optional(),
  kind: z.enum(["fact", "instruction", "decision", "inference"]).optional(),
  workId: idSchema.optional(),
  expiresIn: z.number().int().min(1).max(365).optional(),
  sensitivity: z.enum(["internal", "confidential"]).optional(),
  internalDataOnly: z.literal(true),
});

export const operatorRouter = createTRPCRouter({
  homeActivity: protectedProcedure.query(({ ctx }) => prisma.$transaction(async (db) => {
    const ownerId = ctx.auth.userId;
    const [projects, stops] = await Promise.all([
      db.project.findMany({ where: { userId: ownerId }, select: { id: true, name: true } }),
      db.operatorControl.findMany({ where: { stopped: true }, select: { id: true } }),
    ]);
    const scoped = new Map(projects.map(({ id, name }) => [id, name]));
    const stopped = new Set(stops.map(({ id }) => id));
    const operators = await db.operator.findMany({
      where: { ownerId, projectId: { in: [...scoped.keys()] }, status: { notIn: ["draft", "retired"] } },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, avatar: true, kind: true, projectId: true, status: true, work: {
        where: { status: { in: OPEN_WORK } },
        orderBy: [{ status: "desc" }, { priority: "desc" }, { createdAt: "asc" }], take: 1,
        select: { id: true, title: true, status: true, nextStep: true, plan: true, websiteJobId: true },
      } },
    });
    const jobs = await db.job.findMany({
      where: { id: { in: operators.flatMap(({ work }) => work[0]?.websiteJobId ? [work[0].websiteJobId] : []) } },
      select: { id: true, status: true, projectId: true, startedAt: true },
    });
    const snapshots = await db.qualityRun.findMany({
      where: { projectId: { in: jobs.filter(({ status }) => status === "running").map(({ projectId }) => projectId) }, trigger: "manual", status: "running" },
      select: { projectId: true, startedAt: true, stage: true }, orderBy: { startedAt: "desc" },
    });
    const idleIds = operators.filter(({ work }) => !work.length).map(({ id }) => id);
    const latestReceipts = new Map(await Promise.all(idleIds.map(async (operatorId) => [operatorId, await db.operatorWork.findFirst({
      where: { operatorId, status: { notIn: OPEN_WORK } }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], select: { id: true, title: true, status: true },
    })] as const)));
    const jobStatus = new Map(jobs.map((job) => [job.id, job]));
    return operators.map(({ projectId, work: [work], ...operator }) => {
      const status = stopped.has("all") || stopped.has(operator.kind) ? "platformStopped" : operator.status;
      const job = work?.websiteJobId ? jobStatus.get(work.websiteJobId) : undefined;
      const phase = work?.status === "working" && work.plan ? (JSON.parse(work.plan).steps as OperatorStep[])[work.nextStep] : undefined;
      const check = phase === "previewReview" && job?.startedAt ? snapshots.find((run) => run.projectId === projectId && run.startedAt >= job.startedAt!) : undefined;
      const action = job?.status === "running" || job?.status === "background" ? (phase === "previewReview" ? check?.stage || "Running website preview checks" : "Building and checking the preview") : job?.status === "queued" ? "Waiting for a worker" :
        phase ? stepLabels[phase] : null;
      const completed = latestReceipts.get(operator.id);
      return { ...operator, status, project: scoped.get(projectId)!, work: work ? { id: work.id, title: work.title, status: work.status, action, pdf: false } :
        completed ? { id: completed.id, title: completed.title, status: completed.status, action: null, pdf: true } : null };
    });
  })),

  updateIdentity: protectedProcedure.input(selector.extend({ name: operatorNameSchema, avatar: avatarSchema }))
    .mutation(({ ctx, input }) => operatorTransaction(input.id, async (db) => {
      const ownerId = ctx.auth.userId;
      await ownedOperator(db, input.id, ownerId);
      await db.operator.update({ where: { id: input.id }, data: { name: input.name, avatar: input.avatar } });
      await audit(db, input.id, ownerId, "identity_updated", new Date());
    })),

  setup: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.auth.userId;
    const [projects, successors] = await Promise.all([
      prisma.project.findMany({ where: { userId }, select: { id: true, name: true, mode: true }, orderBy: { updatedAt: "desc" } }),
      LOCAL_AUTH ? prisma.localProfile.findMany({ where: { userId: { not: userId } }, select: { userId: true, name: true }, orderBy: { name: "asc" } }) : [],
    ]);
    return { projects, successors, local: LOCAL_AUTH, costPaise: stepCost() };
  }),
  createWebsiteProject: protectedProcedure.input(z.object({ name: z.string().trim().min(2).max(80) }))
    .mutation(({ ctx, input }) => prisma.project.create({
      data: { userId: ctx.auth.userId, name: input.name, mode: "website" },
      select: { id: true, name: true },
    })),

  propose: protectedProcedure.input(z.object({
    mission: specSchema.shape.mission, current: proposalSchema.optional(),
    feedback: z.string().trim().min(1).max(800).optional(), useModel: z.boolean(),
  })).mutation(async ({ ctx, input }) => {
    if (!input.useModel) return { ...draftFromMission(input.mission), source: "template" as const };
    const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
    const config = resolveProviderConfig(settings, process.env);
    requireOperator(!localOnlyViolation(Boolean(settings?.localOnly), config),
      "Local-only mode blocks the configured model. Use a template or select a local endpoint in Settings.", "FORBIDDEN");
    try {
      const [{ makeModel }, { askAgent }] = await Promise.all([
        import("@/lib/model"), import("@/agent/chat/cited-writing"),
      ]);
      const result = await askAgent("Operator specification", [
        "Propose or refine a Pixie Operator specification. No tools or actions are available.",
        'Return only a JSON object with "name", "mission", and "goals". For a new draft, start with one monthly goal and include all explicitly requested goals, up to six.',
        'A goal has this shape: {"statement":"Complete internal work","metric":"completedJobs","target":4}.',
        `Use exactly one string ID in each "metric" field. The allowed IDs are ${Object.keys(METRICS).join(", ")}.`,
        'Use positive integers for "target". Preserve the requested metrics and exact numeric targets.',
        "For a refinement, start from the supplied draft, apply the requested changes, and preserve the other fields and goals.",
        "Access, capabilities and budgets are configured separately by the owner.",
      ].join("\n"), makeModel(config, 1000, 0.2), JSON.stringify({
        mission: input.mission, draft: input.current, feedback: input.feedback,
      }));
      const parsed = proposalSchema.parse(JSON.parse(result.replace(/^```(?:json)?\s*|\s*```$/g, "")));
      return { ...parsed, source: "model" as const };
    } catch {
      return { ...(input.current ?? draftFromMission(input.mission)), source: "fallback" as const };
    }
  }),

  list: protectedProcedure.query(({ ctx }) => prisma.$transaction(async (db) => {
    const userId = ctx.auth.userId;
    const admin = isOperatorAdmin(userId);
    const projects = await db.project.findMany({ where: { userId }, select: { id: true } });
    const projectGrant = { ownerId: userId, projectId: { in: projects.map(({ id }) => id) } };
    const [operators, openApprovals, verifiedReports, attention, governance, controls, reassignments, capabilityRequests] = await Promise.all([
      db.operator.findMany({
        where: { ownerId: userId }, orderBy: { createdAt: "desc" },
        select: { id: true, name: true, avatar: true, mission: true, status: true, kind: true, autonomy: true, reviewAt: true, rhythm: true },
      }),
      db.operatorWork.findMany({
        where: { operator: projectGrant, status: "awaiting", approvalStatus: "pending", approvalUntil: { gt: new Date() } },
        include: { operator: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 50,
      }),
      db.operatorReport.count({ where: { work: { operator: projectGrant }, verifiedAt: { not: null }, retractedAt: null } }),
      db.operatorAudit.findMany({
        where: {
          operator: { ownerId: userId },
          event: { in: ["approval_requested", "budget_warning", "escalated", "stop", "suspended", "platform_stop", "approval_expired", "step_completed", "website_verified", "website_repair_proposed"] },
          OR: [{ step: null }, { step: { in: ["verify", "websiteVerify"] } }],
          AND: [{ OR: [{ operator: projectGrant }, { event: "suspended" }] }],
        },
        include: { operator: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 15,
      }),
      admin ? db.operator.findMany({
        where: { OR: [{ pendingLevel: { not: null } }, { status: { in: ["stopped", "underReview"] } }] },
        select: { id: true, name: true, ownerId: true, status: true, kind: true, pendingLevel: true, autonomy: true },
        orderBy: { updatedAt: "desc" },
      }) : [],
      db.operatorControl.findMany({ select: { id: true, stopped: true } }),
      db.operator.findMany({
        where: { successorId: userId, status: "suspended", ownerId: { not: userId } },
        select: { id: true, name: true },
      }),
      admin ? db.operatorAudit.findMany({
        where: { event: "capability_requested" }, select: { id: true, detail: true, createdAt: true, operator: { select: { name: true } } },
        orderBy: { createdAt: "desc" }, take: 20,
      }) : [],
    ]);
    return {
      operators: operators.map((operator) => ({
        ...operator, platformStopped: controls.some(({ id, stopped }) => stopped && (id === "all" || id === operator.kind)),
      })), approvals: openApprovals.map(({ id, operatorId, operator, title, approvalUntil }) => ({
        id, operatorId, operatorName: operator.name, title, approvalUntil,
      })),
      verifiedReports, attention, governance, admin, controls: admin ? controls : [], reassignments, capabilityRequests, userId,
    };
  })),

  detail: protectedProcedure.input(selector.extend({ workId: idSchema.optional() })).query(({ ctx, input }) => prisma.$transaction(async (db) => {
    const operator = await ownedOperator(db, input.id, ctx.auth.userId);
    const now = new Date();
    const project = await ownedScope(db, operator);
    const filter = { operatorId: operator.id };
    const report = { select: { verifiedAt: true, createdAt: true, retractedAt: true } } as const;
    const [work, focused, memory, activity, costs, stopped, identified, approved, realised, verified, reviewed, agreed] = await Promise.all([
      project ? db.operatorWork.findMany({
        where: filter, orderBy: { createdAt: "desc" }, take: 100,
        include: { report },
      }) : [],
      input.workId && project ? db.operatorWork.findFirst({ where: { ...filter, id: input.workId }, include: { report } }) : null,
      project ? db.operatorMemory.findMany({ where: filter, orderBy: { updatedAt: "desc" }, take: 100 }) : [],
      db.operatorAudit.findMany({
        where: project ? filter : { ...filter, event: "suspended" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100,
      }),
      project ? progress(db, operator, now) : { goals: [], costPaise: 0 },
      stoppedByAdmin(db, operator.kind),
      project ? db.operatorWork.count({ where: { ...filter, websiteBrief: null, draft: { not: null } } }) : 0,
      project ? db.operatorAudit.count({ where: { ...filter, event: "approve" } }) : 0,
      project ? db.operatorReport.count({ where: { work: filter, retractedAt: null } }) : 0,
      project ? db.operatorReport.count({ where: { work: filter, verifiedAt: { not: null }, retractedAt: null } }) : 0,
      project ? db.operatorWork.count({ where: { ...filter, shadowMatch: { not: null } } }) : 0,
      project ? db.operatorWork.count({ where: { ...filter, shadowMatch: true } }) : 0,
    ]);
    const signal = project && operator.proactive ? await latestProjectSignal(db, operator, project.mode, now) : null;
    const suggestions = (Object.keys(PROJECT_REVIEW_CAPABILITIES) as ProjectReviewCapability[]).filter((capability) =>
      PROJECT_REVIEW_CAPABILITIES[capability].mode === project?.mode && !enabledFor(operator, capability));
    return {
      id: operator.id, spec: readSpec(operator), project, status: operator.status, autonomy: operator.autonomy,
      suggestions, signal: signal?.title ?? null,
      pendingLevel: operator.pendingLevel, shadowEndsAt: operator.shadowEndsAt, stopped,
      steps: availableSteps(operator),
      work: (focused && !work.some((item) => item.id === focused.id) ? [focused, ...work] : work).map(({ observation, plan, ...item }) => ({
        ...item,
        observation: observation ? observationSchema.safeParse(JSON.parse(observation)).data ?? null : null,
        plan: plan ? JSON.parse(plan) as { steps: OperatorStep[]; mode: string; unitPaise: number } : null,
      })),
      memory, activity, ...costs, outcomes: { identified, approved, realised, verified }, shadow: { reviewed, agreed },
    };
  })),

  saveDraft: protectedProcedure.input(z.object({ id: idSchema.optional(), spec: specSchema }))
    .mutation(({ ctx, input }) => saveDraft(ctx.auth.userId, input.spec, input.id)),
  deploy: protectedProcedure.input(selector).mutation(({ ctx, input }) => deploy(ctx.auth.userId, input.id)),
  control: protectedProcedure.input(controlSchema).mutation(({ ctx, input }) => manageOperator(ctx.auth.userId, input)),
  decideLevel: protectedProcedure.input(selector.extend({ approve: z.boolean(), reason: z.string().trim().min(1).max(500) }))
    .mutation(({ ctx, input }) => decideLevel(ctx.auth.userId, input.id, input.approve, input.reason)),
  stopPlatform: protectedProcedure.input(z.object({ kind: z.enum(controlIds), stopped: z.boolean() }))
    .mutation(({ ctx, input }) => setPlatformStop(ctx.auth.userId, input.kind, input.stopped)),

  queue: protectedProcedure.input(selector.extend({
    title: z.string().trim().min(1).max(160).optional(),
    priority: z.number().int().min(0).max(100).default(60),
    websiteBrief: z.string().trim().min(10).max(2400).optional(),
    verifyPreview: z.boolean().optional(),
    review: z.enum(["researchReview", "gitReview"]).optional(),
  }).refine(({ title, websiteBrief, verifyPreview, review }) => Number(Boolean(websiteBrief)) + Number(Boolean(verifyPreview)) + Number(Boolean(review)) <= 1 && (!websiteBrief || Boolean(title)), "Choose one kind of work and include a title for website changes."))
    .mutation(({ ctx, input }) => enqueueUserWork(ctx.auth.userId, input.id, input.title, input.priority, input.websiteBrief, input.verifyPreview, input.review)),
  configureReviews: protectedProcedure.input(selector.extend({
    capability: projectReviewCapability.optional(), enabled: z.boolean(),
  })).mutation(({ ctx, input }) => operatorTransaction(input.id, async (db) => {
    const ownerId = ctx.auth.userId;
    const operator = await ownedOperator(db, input.id, ownerId);
    const now = new Date();
    if (await suspendIfNeeded(db, operator, now)) return;
    requireOperator(["active", "shadow", "paused"].includes(operator.status), "A running or paused Operator is required.");
    const project = await ownedScope(db, operator);
    requireOperator(project, "Restore the project grant first.", "FORBIDDEN");
    if (!input.capability) {
      await db.operator.update({ where: { id: operator.id }, data: { proactive: input.enabled } });
    } else {
      requireOperator(PROJECT_REVIEW_CAPABILITIES[input.capability].mode === project.mode, "This capability requires a matching project.");
      if (input.enabled) requireOperator(operator.autonomy >= 1 && (input.capability !== "previewWatch" || operator.planDepth >= 2), "Use Level 1 or higher and a two-step plan for preview reviews.");
      const selected = new Set(readSpec(operator).capabilities);
      if (input.enabled) selected.add(input.capability); else selected.delete(input.capability);
      await db.operator.update({ where: { id: operator.id }, data: { capabilities: JSON.stringify([...selected]) } });
    }
    await audit(db, operator.id, ownerId, "review_settings_changed", now, { detail: `${input.capability ?? "Proactive reviews"} ${input.enabled ? "enabled" : "disabled"}.` });
  })),
  changeWork: protectedProcedure.input(workActionSchema).mutation(({ ctx, input }) => changeWork(ctx.auth.userId, input)),
  requestCapability: protectedProcedure.input(selector.extend({ name: z.string().trim().min(3).max(160) }))
    .mutation(({ ctx, input }) => operatorTransaction(input.id, async (db) => {
      await ownedOperator(db, input.id, ctx.auth.userId);
      await audit(db, input.id, ctx.auth.userId, "capability_requested", new Date(), { detail: input.name });
    })),

  changeMemory: protectedProcedure.input(memorySchema).mutation(({ ctx, input }) => operatorTransaction(input.id, async (db) => {
    const ownerId = ctx.auth.userId;
    const operator = await ownedOperator(db, input.id, ownerId);
    const now = new Date();
    if (await suspendIfNeeded(db, operator, now)) return;
    requireOperator(!["stopped", "underReview", "retired", "suspended"].includes(operator.status), "This Operator's memory is frozen.");
    requireOperator(await ownedScope(db, operator), "Project access is required to change scoped memory.", "FORBIDDEN");
    const expiresAt = input.expiresIn ? new Date(now.getTime() + input.expiresIn * DAY) : undefined;
    let provenance: string | undefined;
    if (input.workId) {
      requireOperator(await db.operatorWork.findFirst({ where: { id: input.workId, operatorId: input.id } }),
        "The source work item must belong to this Operator.");
      provenance = `work:${input.workId}`;
    }
    if (input.action === "add") {
      requireOperator(input.content && input.kind, "Enter content and choose a memory type.");
      requireOperator(input.kind !== "decision" || provenance, "A decision needs a source work item.");
      const pending = input.kind === "inference";
      const item = await db.operatorMemory.create({
        data: {
          operatorId: operator.id, content: input.content, kind: input.kind, status: pending ? "pending" : "verified",
          confidence: pending ? 50 : 100, sensitivity: input.sensitivity ?? "internal",
          provenance: provenance ?? `owner:${ownerId}`, expiresAt: expiresAt ?? new Date(now.getTime() + 90 * DAY),
        },
      });
      await audit(db, operator.id, ownerId, "memory_added", now, { target: item.id, detail: item.status });
      return;
    }
    const item = await db.operatorMemory.findFirst({ where: { id: input.memoryId ?? "", operatorId: operator.id } });
    requireOperator(item, "Memory item was not found.", "NOT_FOUND");
    if (input.action === "forget") {
      await db.operatorMemory.delete({ where: { id: item.id } });
    } else if (input.action === "promote") {
      requireOperator(item.status === "pending" && item.expiresAt > now, "Only unexpired pending memories can be promoted.");
      await db.operatorMemory.update({ where: { id: item.id }, data: { status: "verified", confidence: 100, kind: "fact" } });
    } else {
      requireOperator(input.content, "Enter the revised memory.");
      await db.operatorMemory.update({ where: { id: item.id }, data: {
        content: input.content, provenance: provenance ?? `owner:${ownerId}`, expiresAt,
        sensitivity: input.sensitivity, ...(item.kind === "inference" && { status: "pending", confidence: 50 }),
      } });
    }
    await audit(db, operator.id, ownerId, `memory_${input.action}`, now, { target: item.id });
  })),
});
