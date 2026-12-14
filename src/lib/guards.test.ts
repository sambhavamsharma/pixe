import { beforeAll, describe, expect, it } from "vitest";

import { tempDir, useTempDatabase } from "@/test/helpers";

/*
 * The guards around user data, against a real (temporary) database: the
 * export gate, interruption recovery, and ownership enforcement through the
 * actual tRPC router - a caller with someone else's project id gets nothing.
 */

process.env.PIXE_CHECKPOINT_DIR = tempDir("guards-blobs");

let prisma: typeof import("./db").default;
let gate: typeof import("./export-gate");
let runs: typeof import("./run-records");
let runContext: typeof import("./run-context");
let store: typeof import("./quality-store");
let aggregate: typeof import("./verification/aggregate");

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("./db")).default;
  gate = await import("./export-gate");
  runs = await import("./run-records");
  runContext = await import("./run-context");
  store = await import("./quality-store");
  aggregate = await import("./verification/aggregate");
}, 120_000);

const report = (status: "passed" | "failed", severity: "blocking" | "warning" = "blocking") =>
  aggregate.buildReport({
    runId: "r",
    projectId: "p",
    mode: "full",
    startedAt: new Date(),
    checks: [
      { id: "typescript", category: "static", name: "tsc", status: "passed", severity: "blocking", message: "", repairable: true, durationMs: 1 },
      { id: "x", category: "static", name: "x", status, severity, message: "", repairable: true, durationMs: 1 },
    ],
  });

describe("export gate", () => {
  it("decides what must be accepted from the outcome", () => {
    expect(gate.requiredAcknowledgement("verified", false)).toBe("none");
    expect(gate.requiredAcknowledgement("verified_with_warnings", false)).toBe("warnings");
    expect(gate.requiredAcknowledgement("incomplete", false)).toBe("blocking");
    expect(gate.requiredAcknowledgement("failed", false)).toBe("blocking");
    expect(gate.requiredAcknowledgement("verified", true)).toBe("blocking");
    expect(gate.gateAllows("warnings", "warnings")).toBe(true);
    expect(gate.gateAllows("blocking", "warnings")).toBe(false);
    expect(gate.gateAllows("blocking", "blocking")).toBe(true);
    expect(gate.gateAllows("warnings", null)).toBe(false);
  });

  it("treats a never-verified project as needing explicit acceptance", async () => {
    const p = await prisma.project.create({ data: { name: "g", userId: "u", mode: "website" } });
    expect(await gate.exportGate(p.id)).toMatchObject({ outcome: "unverified", requires: "blocking" });
  });

  it("goes stale when the project changes after verification", async () => {
    const p = await prisma.project.create({ data: { name: "g", userId: "u", mode: "website", generation: 3 } });
    const id = await store.startQualityRun(p.id, "build", 3);
    await store.completeQualityRun(id, report("failed", "warning"));
    expect(await gate.exportGate(p.id)).toMatchObject({ outcome: "verified_with_warnings", stale: false, requires: "warnings" });

    await prisma.project.update({ where: { id: p.id }, data: { generation: 4 } });
    expect(await gate.exportGate(p.id)).toMatchObject({ stale: true, requires: "blocking" });
  });

  it("ignores export checks when deciding whether the build itself was verified", async () => {
    const p = await prisma.project.create({ data: { name: "g", userId: "u", mode: "website" } });
    const id = await store.startQualityRun(p.id, "export", 0);
    await store.completeQualityRun(id, report("passed"));
    expect((await gate.exportGate(p.id)).outcome).toBe("unverified");
  });
});

describe("run records and interruption recovery", () => {
  it("bumps the generation for runs that write, not for ones that only read", async () => {
    const p = await prisma.project.create({ data: { name: "r", userId: "u", mode: "website" } });
    expect((await runs.startRun(p.id, "website")).generation).toBe(1);
    expect((await runs.startRun(p.id, "verify")).generation).toBe(1);
    expect((await runs.startRun(p.id, "repair")).generation).toBe(2);
  });

  it("records each stage, and reports a run a restart killed as interrupted", async () => {
    const p = await prisma.project.create({ data: { name: "r", userId: "u", mode: "website", liveProgress: '{"turn":3,"max":40,"startedAt":1}' } });
    const { runId } = await runs.startRun(p.id, "website");
    await runs.recordStep(runId, "create-sandbox", "running");
    await runs.recordStep(runId, "create-sandbox", "completed", { ms: 12 });
    await runs.recordStep(runId, "agent-network", "running");

    // No process owns it: it is interrupted.
    expect(runContext.isRunActive(p.id)).toBe(false);
    expect(await runs.recoverInterruptedRuns(p.id)).toBe(1);

    const row = await prisma.run.findUnique({ where: { id: runId! } });
    expect(row?.status).toBe("interrupted");
    expect(JSON.parse(row!.steps).map((s: { id: string; status: string }) => `${s.id}:${s.status}`)).toEqual([
      "create-sandbox:completed",
      "agent-network:running",
    ]);
    const msg = await prisma.message.findFirst({ where: { projectId: p.id } });
    expect(msg).toMatchObject({ type: "CANCELLED", role: "ASSISTANT" });
    expect(msg?.content).toContain("agent-network");
    expect((await prisma.project.findUnique({ where: { id: p.id } }))?.liveProgress).toBeNull();

    // Once only.
    expect(await runs.recoverInterruptedRuns(p.id)).toBe(0);
    // Only database writes, but a dozen of them: under a loaded machine (tsc
    // and the rest of the suite in parallel) this crossed Vitest's 5 s
    // default at 5,004 ms and failed with every assertion true.
  }, 60_000);

  it("leaves a run alone while its job is still in the queue", async () => {
    // Runs happen in the worker now; the queue, not this process's memory, says whether one is going.
    const p = await prisma.project.create({ data: { name: "r", userId: "u", mode: "website" } });
    await runs.startRun(p.id, "website");
    await prisma.job.create({ data: { projectId: p.id, kind: "project-task", status: "running" } });
    expect(await runs.recoverInterruptedRuns(p.id)).toBe(0);
  });
});

describe("ownership through the tRPC router", () => {
  it("refuses another user's project on every quality procedure, and validates specs on the server", async () => {
    const { appRouter } = await import("@/trpc/routers/_app");
    const { createCallerFactory } = await import("@/trpc/init");
    const caller = (userId: string) =>
      createCallerFactory(appRouter)({ auth: { userId } } as unknown as Parameters<ReturnType<typeof createCallerFactory>>[0]);

    const mine = await prisma.project.create({ data: { name: "mine", userId: "alice", mode: "website" } });
    const bob = caller("bob");
    const notFound = { code: "NOT_FOUND" };
    await expect(bob.quality.latest({ projectId: mine.id })).rejects.toMatchObject(notFound);
    await expect(bob.quality.checkpoints({ projectId: mine.id })).rejects.toMatchObject(notFound);
    await expect(bob.quality.versions({ projectId: mine.id })).rejects.toMatchObject(notFound);
    await expect(bob.quality.start({ projectId: mine.id, kind: "repair" })).rejects.toMatchObject(notFound);
    await expect(bob.quality.restore({ projectId: mine.id, checkpointId: "x" })).rejects.toMatchObject(notFound);
    await expect(bob.quality.spec({ projectId: mine.id })).rejects.toMatchObject(notFound);
    await expect(bob.quality.updateSpec({ projectId: mine.id, spec: {} })).rejects.toMatchObject(notFound);

    const alice = caller("alice");
    await expect(alice.quality.updateSpec({ projectId: mine.id, spec: { kind: "fullstack", name: "x", entities: [{ name: "User", fields: [] }] } })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    // Unverified: deploying without accepting that is refused on the server.
    await expect(alice.projects.deploy({ projectId: mine.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    // Importing the whole router (agents, providers, Clerk) is slow on a cold start.
  }, 180_000);

  it("refuses another user's project on the share, pull request and local-run procedures", async () => {
    const { appRouter } = await import("@/trpc/routers/_app");
    const { createCallerFactory } = await import("@/trpc/init");
    const caller = (userId: string) =>
      createCallerFactory(appRouter)({ auth: { userId } } as unknown as Parameters<ReturnType<typeof createCallerFactory>>[0]);

    const site = await prisma.project.create({ data: { name: "site", userId: "alice", mode: "website" } });
    const repo = await prisma.project.create({
      data: {
        name: "repo",
        userId: "alice",
        mode: "repo",
        repoUrl: "https://github.com/alice/r.git",
        messages: {
          create: {
            role: "ASSISTANT",
            type: "RESULT",
            content: "done",
            fragment: { create: { title: "t", files: {}, branch: "pixe/x", pushedBranch: "pixe/x" } },
          },
        },
      },
      include: { messages: { include: { fragment: true } } },
    });
    const fragmentId = repo.messages[0].fragment!.id;

    const bob = caller("bob");
    const notFound = { code: "NOT_FOUND" };
    await expect(bob.share.info({ projectId: site.id })).rejects.toMatchObject(notFound);
    await expect(bob.share.startPublic({ projectId: site.id })).rejects.toMatchObject(notFound);
    await expect(bob.share.stopPublic({ projectId: site.id })).rejects.toMatchObject(notFound);
    await expect(bob.projects.localFallback({ projectId: site.id })).rejects.toMatchObject(notFound);
    await expect(bob.projects.runLocally({ projectId: site.id, model: "pixe-qwen3:4b" })).rejects.toMatchObject(notFound);
    await expect(bob.projects.openPullRequest({ fragmentId, title: "t", body: "", draft: true })).rejects.toMatchObject(notFound);
  }, 180_000);

  /*
   * Starter components' source is pasted into the build prompt, so starting
   * a site from someone else's component id would be a way to read it.
   */
  it("refuses to start a site from another user's saved component", async () => {
    const { appRouter } = await import("@/trpc/routers/_app");
    const { createCallerFactory } = await import("@/trpc/init");
    const caller = (userId: string) =>
      createCallerFactory(appRouter)({ auth: { userId } } as unknown as Parameters<ReturnType<typeof createCallerFactory>>[0]);

    const theirs = await prisma.savedComponent.create({
      data: { userId: "alice", name: "Secret", kind: "hero", summary: "s", source: "x", sourceHash: "guards-starter" },
    });
    await expect(
      caller("bob").projects.create({ value: "a site", mode: "website", deferRun: true, starterComponentIds: [theirs.id] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await prisma.project.count({ where: { userId: "bob" } })).toBe(0);
  }, 180_000);
});
