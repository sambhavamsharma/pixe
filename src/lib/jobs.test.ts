import { beforeAll, describe, expect, it } from "vitest";

import { useTempDatabase } from "@/test/helpers";

/*
 * The queue between the web server and the worker, against a real
 * (temporary) database. What matters is the rules the web server relies on:
 * one thing per project, a new message may take over background checks but
 * never a running build, Stop reaches running and queued work, and a request
 * the web server waits on comes back with its result or its error.
 */

let prisma: typeof import("./db").default;
let jobs: typeof import("./jobs");

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("./db")).default;
  jobs = await import("./jobs");
}, 120_000);

const project = () => prisma.project.create({ data: { name: "q", userId: "u", mode: "website" } });

describe("the job queue", () => {
  it("reports a project as busy while it has a queued, running or background job", async () => {
    const p = await project();
    expect((await jobs.projectActivity(p.id)).busy).toBe(false);
    const job = await jobs.enqueueJob(p.id, "project-task", { value: "x" });
    expect(await jobs.isProjectBusy(p.id)).toBe(true);
    await prisma.job.update({ where: { id: job.id }, data: { status: "done" } });
    expect(await jobs.isProjectBusy(p.id)).toBe(false);
  });

  it("refuses new work while a build runs, but takes over from background checks", async () => {
    const p = await project();
    const build = await prisma.job.create({ data: { projectId: p.id, kind: "project-task", status: "running" } });
    await expect(jobs.takeProjectFor(p.id, "project-task", {}, "busy")).rejects.toMatchObject({ code: "CONFLICT" });

    await prisma.job.update({ where: { id: build.id }, data: { status: "background" } });
    const activity = await jobs.projectActivity(p.id);
    expect(activity.claimable).toBe(true);
    const next = await jobs.takeProjectFor(p.id, "project-task", {}, "busy");
    expect(next.status).toBe("queued");
    // The checks were asked to stop, so the queued build can run once they have.
    expect((await prisma.job.findUnique({ where: { id: build.id } }))?.stopRequested).toBe(true);
    // And a second message does not queue another build behind the same checks.
    await expect(jobs.takeProjectFor(p.id, "project-task", {}, "busy")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("Stop reaches the running job and cancels anything still queued", async () => {
    const p = await project();
    const running = await prisma.job.create({ data: { projectId: p.id, kind: "project-task", status: "running" } });
    const queued = await prisma.job.create({ data: { projectId: p.id, kind: "quality", status: "queued" } });
    await jobs.requestStop(p.id);
    expect((await prisma.job.findUnique({ where: { id: running.id } }))?.stopRequested).toBe(true);
    expect((await prisma.job.findUnique({ where: { id: queued.id } }))?.status).toBe("cancelled");
  });

  it("hands a waiting request its result, or its error with the code to show", async () => {
    const p = await project();
    const ok = await jobs.enqueueJob(p.id, "restore", {});
    // Prisma queries are lazy: .then() is what sends one.
    setTimeout(() => prisma.job.update({ where: { id: ok.id }, data: { status: "done", result: JSON.stringify({ written: ["a"] }) } }).then(() => {}), 50);
    await expect(jobs.awaitJob(ok.id, 5000)).resolves.toEqual({ written: ["a"] });

    const bad = await jobs.enqueueJob(p.id, "edit-text", {});
    setTimeout(
      () =>
        prisma.job
          .update({
            where: { id: bad.id },
            data: { status: "failed", error: jobs.encodeJobError(new jobs.JobError("That text appears in 2 places", "PRECONDITION_FAILED")) },
          })
          .then(() => {}),
      50,
    );
    await expect(jobs.awaitJob(bad.id, 5000)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "That text appears in 2 places" });
  });

  it("an edit's answer arrives as soon as the edit is done, not after its re-check", async () => {
    const p = await project();
    const edit = await jobs.enqueueJob(p.id, "edit-text", {});
    // The worker marks it "background" with the result while the re-check runs.
    await prisma.job.update({ where: { id: edit.id }, data: { status: "background", result: JSON.stringify({ file: "app/page.tsx" }) } });
    await expect(jobs.awaitJob(edit.id, 2000)).resolves.toEqual({ file: "app/page.tsx" });
  });

  it("says when no worker is alive to run anything", async () => {
    const p = await project();
    await jobs.enqueueJob(p.id, "project-task", {});
    expect((await jobs.projectActivity(p.id)).waitingForWorker).toBe(true);
    await prisma.workerHeartbeat.create({ data: { id: "w1", pid: 1, mode: "external" } });
    expect((await jobs.projectActivity(p.id)).waitingForWorker).toBe(false);
  });
});
