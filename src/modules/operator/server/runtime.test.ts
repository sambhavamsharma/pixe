import { execFileSync } from "node:child_process";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { TEMPLATES, type OperatorSpec } from "../spec";

const ownerId = "operator-owner";
const successorId = "operator-successor";
let prisma: typeof import("@/lib/db").prisma;
let operatorRouter: typeof import("./procedures").operatorRouter;
let runOperatorTick: typeof import("./runtime").runOperatorTick;
let dir: string;
let file: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "pixe-operator-"));
  file = path.join(dir, "operator.db");
  writeFileSync(file, "");
  vi.stubEnv("DATABASE_URL", `file:${file.replaceAll("\\", "/")}`);
  vi.stubEnv("NEXT_PUBLIC_PIXE_AUTH", "local");
  vi.stubEnv("PIXE_LOCAL_USER_ID", ownerId);
  vi.stubEnv("PIXE_OPERATOR_STEP_COST_PAISE", "10");
  const sql = execFileSync(process.execPath, [
    "node_modules/prisma/build/index.js", "migrate", "diff", "--from-empty", "--to-schema-datamodel", "prisma/schema.prisma", "--script",
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  ({ prisma } = await import("@/lib/db"));
  for (const statement of sql.replace(/^--.*$/gm, "").split(";").map((value) => value.trim()).filter(Boolean)) {
    await prisma.$executeRawUnsafe(statement);
  }
  await prisma.localProfile.createMany({ data: [{ userId: ownerId, name: "Owner" }, { userId: successorId, name: "Successor" }] });
  ({ operatorRouter } = await import("./procedures"));
  ({ runOperatorTick } = await import("./runtime"));
}, 20000);

afterAll(async () => {
  await prisma?.$disconnect();
  if (file) unlinkSync(file);
  if (dir) rmdirSync(dir);
  vi.unstubAllEnvs();
});

const caller = (userId: string) => operatorRouter.createCaller({ auth: { userId } });

async function createOperator(overrides: Partial<OperatorSpec> = {}, mode = "chat") {
  const project = await prisma.project.create({ data: { userId: ownerId, name: "Delivery", mode } });
  const owner = caller(ownerId);
  const spec: OperatorSpec = {
    ...TEMPLATES.projectDelivery, successorId, projectId: project.id, kind: "enterprise", autonomy: 2,
    rhythm: "event", schedule: "00:00", timezone: "UTC", capabilities: ["inspectProject", "draftReport", "publishReport"],
    publishPolicy: "approval", dailyActions: 30, monthlyPaise: 1000, planDepth: 4,
    reviewAt: new Date(Date.now() + 60 * 86_400_000).toISOString(), expiresAt: null, internalDataOnly: true,
    proactive: false, weeklyReport: false, ...overrides,
  };
  const { id } = await owner.saveDraft({ spec });
  await owner.deploy({ id });
  return { owner, id, project, spec };
}

async function drain(ticks: number) {
  for (let i = 0; i < ticks; i++) await runOperatorTick();
}

const activateAfterShadow = async (owner: ReturnType<typeof caller>, id: string) => {
  // Advance only the persisted clock in the isolated database.
  await prisma.operator.update({ where: { id }, data: { shadowEndsAt: new Date(Date.now() - 1000) } });
  await owner.control({ id, action: "activate" });
};

describe("Operator with Pixie persistence, tRPC and the worker", () => {
  it("turns a new research document into one scoped proactive receipt and protects it from another profile", async () => {
    const { owner, id, project } = await createOperator({
      ...TEMPLATES.researchAnalyst, capabilities: ["inspectProject", "researchReview"], proactive: true,
    });
    const other = await prisma.project.create({ data: { userId: successorId, name: "Private research" } });
    await prisma.document.createMany({ data: [
      { projectId: project.id, name: "Field notes.txt", kind: "text", chars: 76, text: "Research evidence on delivery schedules", chunks: JSON.stringify([{ i: 0, text: "Research evidence on delivery schedules records six Friday releases." }]) },
      { projectId: other.id, name: "Unrelated notes.txt", kind: "text", chars: 16, text: "Private findings", chunks: JSON.stringify([{ i: 0, text: "Private findings." }]) },
    ] });
    await drain(3);
    const rows = await prisma.operatorWork.findMany({ where: { operatorId: id, sourceKey: { startsWith: "project-review:researchReview:" } } });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("recommended");
    const { getWorkReceipt } = await import("./receipt");
    const receipt = await getWorkReceipt(ownerId, id, rows[0].id);
    expect(receipt?.changed.join(" ")).toContain("six Friday releases");
    expect(receipt?.changed.join(" ")).not.toContain("Private findings");
    expect(await getWorkReceipt(successorId, id, rows[0].id)).toBeNull();
    await owner.control({ id, action: "retire" });
  });

  it("turns a changed Git fragment into a new receipt once and preserves the recorded check failure", async () => {
    const { owner, id, project } = await createOperator({ ...TEMPLATES.gitReviewer, capabilities: ["inspectProject", "gitReview"], proactive: true }, "repo");
    const message = await prisma.message.create({ data: { role: "ASSISTANT", type: "RESULT", content: "Updated onboarding copy", projectId: project.id,
      fragment: { create: { title: "Onboarding copy", branch: "onboarding-copy", commitSha: "9cd05f1", files: { "docs/onboarding.md": "Updated guide" }, checksPassed: false, checksOutput: "Docs consistency check failed." } },
    }, include: { fragment: true } });
    await drain(3);
    const first = await prisma.operatorWork.findFirstOrThrow({ where: { operatorId: id, sourceKey: { startsWith: "project-review:gitReview:" } } });
    const { getWorkReceipt } = await import("./receipt");
    expect((await getWorkReceipt(ownerId, id, first.id))?.open.join(" ")).toContain("Docs consistency check failed");
    await prisma.fragment.update({ where: { id: message.fragment!.id }, data: { checksPassed: true, checksOutput: "Docs consistency check passed.", updatedAt: new Date(Date.now() + 1) } });
    await drain(3);
    expect(await prisma.operatorWork.count({ where: { operatorId: id, sourceKey: { startsWith: "project-review:gitReview:" } } })).toBe(2);
    await owner.control({ id, action: "retire" });
  });

  it("advances past its own verification job without creating a duplicate review", async () => {
    const { owner, id, project } = await createOperator({}, "website");
    const finishedAt = new Date(Date.now() + 500);
    const job = await prisma.job.create({ data: { projectId: project.id, kind: "quality", status: "done", finishedAt } });
    await prisma.operatorWork.create({ data: { operatorId: id, title: "Verified preview", origin: "user", priority: 60, status: "verified", websiteJobId: job.id } });
    await runOperatorTick(new Date(finishedAt.getTime() + 500));
    expect(await prisma.operatorWork.count({ where: { operatorId: id, sourceKey: `job:${job.id}` } })).toBe(0);
    expect((await prisma.operator.findUniqueOrThrow({ where: { id } })).eventAt).toEqual(finishedAt);
    await owner.control({ id, action: "retire" });
  });

  it("accepts a single goal and counts only scoped metrics in the current month", async () => {
    const { owner, id, project } = await createOperator({
      goals: [{ statement: "Pass website checks", metric: "passedVerifications", target: 4 }],
    });
    const other = await prisma.project.create({ data: { userId: ownerId, name: "Unrelated project" } });
    const finished = new Date();
    const previous = new Date(Date.UTC(finished.getUTCFullYear(), finished.getUTCMonth(), 0));
    await prisma.qualityRun.createMany({ data: [
      { projectId: project.id, trigger: "manual", status: "completed", outcome: "verified", completedAt: finished },
      { projectId: project.id, trigger: "manual", status: "completed", outcome: "verified_with_warnings", completedAt: finished },
      { projectId: project.id, trigger: "manual", status: "completed", outcome: "failed", blocking: 1, completedAt: finished },
      { projectId: project.id, trigger: "manual", status: "completed", outcome: "verified", completedAt: previous },
      { projectId: other.id, trigger: "manual", status: "completed", outcome: "verified", completedAt: finished },
    ] });

    expect((await owner.detail({ id })).goals).toEqual([
      { statement: "Pass website checks", metric: "passedVerifications", target: 4, value: 2, verification: "system" },
    ]);
    await owner.control({ id, action: "retire" });
  });

  it("deduplicates scoped events, requires approval, and verifies one publication across reconnects", async () => {
    const { owner, id, project, spec } = await createOperator();
    const outsider = caller(successorId);
    await expect(outsider.detail({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(outsider.saveDraft({ spec: { ...spec, successorId: ownerId } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(owner.control({ id, action: "activate" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const foreign = await prisma.project.create({ data: { userId: successorId, name: "A different project" } });
    const job = await prisma.job.create({ data: { projectId: project.id, kind: "quality", status: "done", finishedAt: new Date() } });
    await prisma.job.create({ data: { projectId: foreign.id, kind: "quality", status: "failed", finishedAt: new Date() } });
    await drain(5);
    const shadow = await owner.detail({ id });
    expect(shadow.work).toHaveLength(1);
    const [recommendation] = shadow.work;
    expect(recommendation).toMatchObject({ status: "recommended", origin: "event", observation: { job: { id: job.id } }, report: null });
    await owner.changeWork({ id, workId: recommendation.id, action: "agree" });
    expect((await owner.detail({ id })).shadow).toEqual({ reviewed: 1, agreed: 1 });

    await activateAfterShadow(owner, id);
    await owner.queue({ id, title: "Release readiness" });
    await drain(4);
    const approval = (await owner.list()).approvals.find((item) => item.operatorId === id)!;
    expect(approval.title).toBe("Release readiness");
    await expect(outsider.changeWork({ id, workId: approval.id, action: "approve" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await owner.changeWork({ id, workId: approval.id, action: "approve" });
    await owner.stopPlatform({ kind: "enterprise", stopped: true });
    await drain(3);
    expect(await prisma.operatorReport.count({ where: { workId: approval.id } })).toBe(0);
    await owner.stopPlatform({ kind: "enterprise", stopped: false });
    await drain(1);
    expect(await prisma.operatorReport.findUnique({ where: { workId: approval.id } })).toMatchObject({ verifiedAt: null });
    await prisma.$disconnect();
    await drain(3);
    const done = await owner.detail({ id, workId: approval.id });
    expect(done.outcomes).toMatchObject({ approved: 1, realised: 1, verified: 1 });
    expect(done.costPaise).toBe(60);
    expect(done.activity.filter((item) => item.step === "publish")).toHaveLength(1);
    await owner.changeWork({ id, workId: approval.id, action: "retract", reason: "Superseded by a later release." });
    expect((await owner.detail({ id })).outcomes).toMatchObject({ approved: 1, realised: 0, verified: 0 });
    await owner.control({ id, action: "retire" });
  });

  it("escalates spending limits, freezes emergency-stopped work, and expires approvals", async () => {
    const capped = await createOperator({ monthlyPaise: 10, rhythm: "schedule", schedule: "00:00" });
    await drain(4);
    expect((await capped.owner.detail({ id: capped.id })).work).toEqual([
      expect.objectContaining({ origin: "schedule", status: "escalated", reason: "The monthly spending limit would be exceeded." }),
    ]);
    await capped.owner.control({ id: capped.id, action: "retire" });
    const { owner, id, project } = await createOperator();
    await activateAfterShadow(owner, id);
    await prisma.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", completedAt: new Date(), status: "completed", outcome: "verified" },
    });
    await owner.queue({ id, title: "Approval expiry" });
    await drain(4);
    const [first] = (await owner.detail({ id })).work;
    await prisma.operatorWork.update({ where: { id: first.id }, data: { approvalUntil: new Date(Date.now() - 1000) } });
    await owner.changeWork({ id, workId: first.id, action: "approve" });
    expect((await owner.detail({ id })).work[0].status).toBe("expired");

    await owner.queue({ id, title: "Stop before publication" });
    await drain(4);
    const [second] = (await owner.detail({ id })).work;
    await owner.changeWork({ id, workId: second.id, action: "approve" });
    await owner.control({ id, action: "stop", reason: "Stop requested by the owner." });
    await drain(4);
    expect(await prisma.operatorWork.findUnique({ where: { id: second.id } })).toMatchObject({ status: "cancelled", approvalStatus: "invalidated" });
    expect(await prisma.operatorReport.count({ where: { workId: second.id } })).toBe(0);
    await expect(owner.changeMemory({ id, action: "add", content: "Test", kind: "fact", internalDataOnly: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("suspends automatically when the owner loses the project grant", async () => {
    const { owner, id, project } = await createOperator();
    await owner.queue({ id, title: "Loss of project access" });
    await drain(3);
    expect((await owner.detail({ id })).work[0].draft).toContain("Loss of project access");
    await owner.changeMemory({ id, action: "add", kind: "fact", content: "Scoped delivery note", internalDataOnly: true });
    await owner.queue({ id, title: "Queued when access changed" });
    await prisma.project.update({ where: { id: project.id }, data: { userId: successorId } });
    const immediate = await owner.detail({ id });
    expect(immediate).toMatchObject({ project: null, work: [], memory: [] });
    expect(JSON.stringify(await owner.list())).not.toContain("Scoped delivery note");
    await drain(1);
    const detail = await owner.detail({ id });
    expect(detail).toMatchObject({ status: "suspended", project: null, work: [] });
    expect(await prisma.operatorWork.count({ where: { operatorId: id, status: "cancelled" } })).toBe(1);
    await caller(successorId).control({ id, action: "reassign" });
    expect((await caller(successorId).detail({ id })).status).toBe("draft");
  });

  it("invalidates publication when a newer verification contradicts the approved evidence", async () => {
    const { owner, id, project } = await createOperator();
    await activateAfterShadow(owner, id);
    await prisma.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", completedAt: new Date(Date.now() - 1000), status: "completed", outcome: "verified" },
    });
    await owner.queue({ id, title: "Go/no-go for release" });
    await drain(4);
    const [original] = (await owner.detail({ id })).work;
    await owner.changeWork({ id, workId: original.id, action: "approve" });
    await prisma.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", completedAt: new Date(), status: "completed", outcome: "failed", blocking: 5 },
    });
    await drain(2);
    expect(await prisma.operatorReport.count({ where: { workId: original.id } })).toBe(0);
    expect(await prisma.operatorWork.findUnique({ where: { id: original.id } })).toMatchObject({
      status: "escalated", approvalStatus: "invalidated",
    });
    await owner.control({ id, action: "retire" });
  });

  it("expires an approved, unexecuted publication during a pause", async () => {
    const { owner, id, project } = await createOperator();
    await activateAfterShadow(owner, id);
    await prisma.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", completedAt: new Date(), status: "completed", outcome: "verified" },
    });
    await owner.queue({ id, title: "An approved report waiting for execution" });
    await drain(4);
    const [work] = (await owner.detail({ id })).work;
    await owner.changeWork({ id, workId: work.id, action: "approve" });
    await owner.control({ id, action: "pause" });
    await prisma.operatorWork.update({ where: { id: work.id }, data: { approvalUntil: new Date(Date.now() - 1000) } });
    await drain(2);
    expect(await prisma.operatorWork.findUnique({ where: { id: work.id } })).toMatchObject({
      status: "expired", approvalStatus: "expired",
    });
    expect(await prisma.operatorReport.count({ where: { workId: work.id } })).toBe(0);
    await owner.control({ id, action: "retire" });
  });

  it("turns contradictory release evidence into a hold and applies reviewer feedback to a new draft", async () => {
    const { owner, id, project } = await createOperator();
    for (const status of ["failed", "done"]) {
      await prisma.job.create({
        data: { projectId: project.id, kind: "quality", status, finishedAt: new Date(Date.now() - (status === "failed" ? 2000 : 1000)) },
      });
    }
    await prisma.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", status: "completed", outcome: "failed", blocking: 3, completedAt: new Date() },
    });
    await activateAfterShadow(owner, id);
    await owner.queue({ id, title: "Assess release readiness despite a green job" });
    await drain(4);
    const [original] = (await owner.detail({ id })).work;
    expect(original).toMatchObject({ status: "awaiting", approvalStatus: "pending" });
    expect(original.draft).toContain("HOLD");
    expect(original.draft).toMatch(/3 blocking findings/);
    expect(original.observation?.job?.status).toBe("done");
    const feedback = "Make this a concise failure triage. Lead with failed jobs and blockers.";
    await owner.changeWork({ id, workId: original.id, action: "requestChanges", reason: feedback });
    await drain(4);
    const revision = (await owner.detail({ id })).work.find((item) => item.sourceKey === `revision:${original.id}`)!;
    expect(revision).toMatchObject({ status: "awaiting", approvalStatus: "pending", report: null });
    expect(revision.draft).toContain("Failure triage");
    expect(revision.draft).toContain("Failed Pixie job");
    expect(revision.draft).not.toContain(feedback);
    expect(revision.draft).not.toContain("Track completed project jobs this month");
    await expect(owner.changeWork({ id, workId: original.id, action: "approve" })).rejects.toMatchObject({ code: "CONFLICT" });
    await owner.changeWork({ id, workId: revision.id, action: "approve" });
    await drain(2);
    expect(await prisma.operatorReport.findUnique({ where: { workId: revision.id } })).toMatchObject({
      body: revision.draft, verifiedAt: expect.any(Date),
    });
    expect(await prisma.operatorReport.count({ where: { workId: original.id } })).toBe(0);
    await owner.control({ id, action: "retire" });
  });

  it("deduplicates a multi-batch event burst and puts failed jobs ahead of completed jobs", async () => {
    const { owner, id, project } = await createOperator();
    const finishedAt = new Date(Date.now() + 1000);
    const jobs = Array.from({ length: 28 }, (_, index) => ({
      id: `burst-${project.id}-${String(index).padStart(2, "0")}`,
      projectId: project.id, kind: "quality", status: index % 4 === 0 ? "failed" : "done", finishedAt,
    }));
    await prisma.job.createMany({ data: jobs });
    for (let index = 0; index < 4; index++) await runOperatorTick(new Date(finishedAt.getTime() + index + 1));
    const actual = await prisma.operatorWork.findMany({ where: { operatorId: id } });
    expect(actual).toHaveLength(28);
    expect(new Set(actual.map((item) => item.sourceRef)).size).toBe(28);
    expect(actual.filter((item) => item.plan).every((item) => item.priority === 85)).toBe(true);
    expect(actual.filter((item) => item.plan).length).toBeGreaterThan(0);
    await owner.control({ id, action: "retire" });
  });

  it("honors the platform's local-only policy before the hire wizard can call a hosted model", async () => {
    const userId = "private-onboarding-owner";
    await prisma.settings.create({
      data: { userId, localOnly: true, provider: "openrouter", reasoningModel: "example/hosted-model" },
    });
    const input = { mission: "Identify the release risks in the internal delivery project." };
    const user = caller(userId);
    await expect(user.propose({ ...input, useModel: true })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Local-only mode") });
    expect(await user.propose({ ...input, useModel: false })).toMatchObject({ source: "template" });
  });

  it("rechecks website approval at worker start and cancels only the linked website job", async () => {
    const { owner, id, project } = await createOperator({ capabilities: ["inspectProject", "buildWebsite"] }, "website");
    const brief = "Add visible opening hours on the contact page and verify that the page loads.";
    await activateAfterShadow(owner, id);
    await owner.queue({ id, title: "Opening hours", websiteBrief: brief });
    await drain(1);
    const [first] = (await owner.detail({ id })).work;
    expect(first.status).toBe("awaiting");
    expect(await prisma.job.count({ where: { projectId: project.id } })).toBe(0);
    await owner.changeWork({ id, workId: first.id, action: "approve" });
    await drain(1);
    const launched = await prisma.operatorWork.findUniqueOrThrow({ where: { id: first.id } });
    expect(launched.websiteJobId).toBeTruthy();
    const jobId = launched.websiteJobId!;
    await prisma.job.update({ where: { id: jobId }, data: { status: "running", startedAt: new Date() } });
    await prisma.project.update({ where: { id: project.id }, data: { generation: { increment: 1 } } });
    const { startApprovedWebsiteRun } = await import("./website");
    await expect(startApprovedWebsiteRun({ projectId: project.id, jobId, operatorId: id, workId: first.id }))
      .rejects.toThrow(/revision changed/);
    expect(await prisma.run.count({ where: { projectId: project.id } })).toBe(0);
    const unrelated = await prisma.job.create({ data: { projectId: project.id, kind: "quality" } });
    await owner.control({ id, action: "stop", reason: "Testing the scoped stop." });
    expect(await prisma.job.findUnique({ where: { id: jobId } })).toMatchObject({ stopRequested: true });
    expect(await prisma.job.findUnique({ where: { id: unrelated.id } })).toMatchObject({ status: "queued", stopRequested: false });
  });

  it("keeps Level 3 behind independent review and a verified Shadow history", async () => {
    vi.stubEnv("PIXE_OPERATOR_ADMIN_IDS", successorId);
    const { owner, id } = await createOperator({ autonomy: 3, publishPolicy: "auto" });
    const admin = caller(successorId);
    expect((await owner.detail({ id })).status).toBe("pending");
    await expect(owner.decideLevel({ id, approve: true, reason: "Self approval attempt." })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await admin.decideLevel({ id, approve: true, reason: "Approved for initial Shadow evaluation." });
    await owner.queue({ id, title: "Shadow history" });
    await drain(3);
    const [recommendation] = (await owner.detail({ id })).work;
    await owner.changeWork({ id, workId: recommendation.id, action: "agree" });
    await activateAfterShadow(owner, id);
    await expect(owner.control({ id, action: "autonomy", level: 3 })).rejects.toThrow(/28 active days/);
    await prisma.operator.update({ where: { id }, data: { level2Since: new Date(Date.now() - 29 * 86_400_000) } });
    await owner.control({ id, action: "autonomy", level: 3 });
    expect((await owner.detail({ id })).autonomy).toBe(2);
    await admin.decideLevel({ id, approve: true, reason: "Confirmed sufficient Shadow agreement and Level 2 experience." });
    expect((await owner.detail({ id })).autonomy).toBe(3);
    await owner.control({ id, action: "autonomy", level: 4 });
    expect(await owner.detail({ id })).toMatchObject({ autonomy: 3, pendingLevel: 4 });
    await expect(owner.decideLevel({ id, approve: true, reason: "Self approval attempt." })).rejects.toThrow(/Another administrator/);
    await admin.decideLevel({ id, approve: true, reason: "Approved the scoped Level 4 promotion." });
    expect(await owner.detail({ id })).toMatchObject({ autonomy: 4, pendingLevel: null });
  });

  it("shows scoped live work and starts a Level 4 preview without per-task approval", async () => {
    const { owner, id, project } = await createOperator({ kind: "team", capabilities: ["inspectProject", "draftReport", "failureTriage", "releaseReadiness", "goalPacing", "buildWebsite"] }, "website");
    await activateAfterShadow(owner, id);
    // Exercise the independent policy boundary once promotion has already been authorized.
    await prisma.operator.update({ where: { id }, data: { autonomy: 4 } });
    await owner.updateIdentity({ id, name: "Orbit", avatar: "moth" });
    await expect(caller(successorId).updateIdentity({ id, name: "Unauthorised", avatar: "petal" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await owner.queue({ id, title: "Opening hours", websiteBrief: "Add opening hours to the contact page and verify that it loads." });
    expect(await owner.homeActivity()).toContainEqual(expect.objectContaining({ id, name: "Orbit", avatar: "moth", kind: "team", work: expect.objectContaining({ status: "queued", title: "Opening hours" }) }));
    expect((await caller(successorId).homeActivity()).some((item) => item.id === id)).toBe(false);
    await drain(2);
    const [work] = (await owner.detail({ id })).work;
    expect(work).toMatchObject({ status: "working", approvalStatus: null, decidedBy: null });
    const jobId = work.websiteJobId!;
    expect(jobId).toBeTruthy();
    await prisma.job.update({ where: { id: jobId }, data: { status: "running", startedAt: new Date() } });
    expect(await owner.homeActivity()).toContainEqual(expect.objectContaining({ id, work: expect.objectContaining({ action: "Building and checking the preview" }) }));
    const { startApprovedWebsiteRun } = await import("./website");
    await expect(startApprovedWebsiteRun({ projectId: project.id, jobId, operatorId: id, workId: work.id })).resolves.toMatchObject({ project: { mode: "website", userId: ownerId } });
    await owner.stopPlatform({ kind: "team", stopped: true });
    expect(await owner.homeActivity()).toContainEqual(expect.objectContaining({ id, status: "platformStopped" }));
    expect(await prisma.job.findUnique({ where: { id: jobId } })).toMatchObject({ stopRequested: true });
    await owner.stopPlatform({ kind: "team", stopped: false });
    await owner.control({ id, action: "retire" });
  });
});
