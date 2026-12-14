import { listTraces, readTrace } from "@/lib/call-trace";
import { WEBSITE_VERSION_KINDS } from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { projectActivity } from "@/lib/jobs";
import { parseReport } from "@/lib/quality-store";
import { rosterFor } from "@/lib/team-roster";
import { buildTeamStatus } from "@/lib/team-status";

const MAX_RUNS = 25;
const BUILD_KINDS = ["website", "repo", "chat"];
const BUILD_CHECKS = ["build", "follow-up"];

export async function readTeamWorkflow(project: { id: string; mode: string }, requested: string | null) {
  const projectId = project.id;
  const traces = listTraces(projectId);
  const traceById = new Map(traces.map((trace) => [trace.runId, trace]));
  const [runs, checks, activity] = await Promise.all([
    prisma.run.findMany({
      where: { projectId, kind: { in: [...BUILD_KINDS, "verify", "repair"] } },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: MAX_RUNS * 2,
      select: { id: true, kind: true, status: true, startedAt: true, completedAt: true, generation: true, stage: true, error: true },
    }),
    project.mode === "website" ? prisma.qualityRun.findMany({
      where: { projectId, trigger: { not: "export" } }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], take: MAX_RUNS * 2,
      select: { id: true, trigger: true, startedAt: true, completedAt: true, generation: true, status: true },
    }) : [],
    projectActivity(projectId),
  ]);
  const pipelines = runs.filter((run) => BUILD_KINDS.includes(run.kind));
  const building = (quality: typeof checks[number], run: typeof runs[number]) =>
    run.kind === "website" && BUILD_CHECKS.includes(quality.trigger) && quality.generation === run.generation && quality.startedAt >= run.startedAt;
  const knownIds = new Set(runs.map((run) => run.id));
  const deliveries = project.mode === "repo" && !pipelines.length && !traces.length
    ? await prisma.fragment.findMany({
        where: { message: { projectId }, commitSha: { not: null } }, take: MAX_RUNS,
        orderBy: { createdAt: "desc" }, select: { id: true, title: true, branch: true, commitSha: true, checksPassed: true, checksOutput: true, createdAt: true },
      })
    : [];
  const choices = [
    ...pipelines.map((run) => ({ id: run.id, kind: run.kind, startedAt: run.startedAt })),
    ...checks.filter((check) => !pipelines.some((run) => building(check, run)))
      .map((check) => ({ id: `check:${check.id}`, kind: check.trigger === "repair" ? "repair" : "verification", startedAt: check.startedAt })),
    ...traces.filter((trace) => !knownIds.has(trace.runId)).map((trace) => ({ id: trace.runId, kind: "trace", startedAt: trace.modified })),
    ...deliveries.map((fragment) => ({ id: `commit:${fragment.id}`, kind: "commit", startedAt: fragment.createdAt })),
  ].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).slice(0, MAX_RUNS);
  const selected = requested ? choices.find((choice) => choice.id === requested) : choices[0];
  const run = runs.find((record) => record.id === selected?.id);
  const check = checks.find((record) => `check:${record.id}` === selected?.id || Boolean(run && building(record, run)));
  const checkRun = !run && check ? runs.find((record) =>
    record.kind === (check.trigger === "repair" ? "repair" : "verify") && record.generation === check.generation &&
    record.startedAt <= check.startedAt && (!record.completedAt || record.completedAt >= check.startedAt),
  ) : undefined;
  const traceId = run?.id ?? checkRun?.id ?? (selected?.kind === "trace" ? selected.id : undefined);
  const hasTrace = Boolean(traceId && traceById.has(traceId));
  const entries = traceId && hasTrace ? readTrace(projectId, traceId) : [];
  const [quality, reply] = await Promise.all([
    check ? prisma.qualityRun.findFirst({
      where: { id: check.id, projectId },
      select: {
        id: true, generation: true, status: true, outcome: true, stage: true, error: true, report: true,
        passed: true, failed: true, skipped: true, errored: true, blocking: true, warnings: true, completedAt: true,
        attempts: {
          orderBy: { attempt: "asc" },
          select: { id: true, attempt: true, strategy: true, outcome: true, filesChanged: true, rollbackReason: true },
        },
      },
    }) : null,
    run ? prisma.message.findFirst({
      where: {
        projectId, role: "ASSISTANT", type: { in: ["RESULT", "PARTIAL", "QUESTION", "ERROR", "CANCELLED"] },
        createdAt: { gte: run.startedAt, lte: run.completedAt ?? undefined },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { type: true, content: true, fragment: { select: { title: true, branch: true, commitSha: true, checksPassed: true, checksOutput: true } } },
    }) : null,
  ]);
  const delivery = deliveries.find((fragment) => `commit:${fragment.id}` === selected?.id) ?? reply?.fragment ?? null;
  const revision = project.mode === "website" && (quality || run) ? await prisma.checkpoint.findFirst({
    where: { projectId, generation: quality?.generation ?? run?.generation, kind: { in: WEBSITE_VERSION_KINDS } },
    select: { generation: true },
  }) : null;
  const activeJob = activity.kind && ["project-task", "operator-website", "quality", "verify-after-edit", "edit-text", "edit-image", "restore"].includes(activity.kind);
  const verificationRunning = Boolean(activeJob && quality?.status === "running");
  const running = Boolean(activeJob && (verificationRunning || (run ?? checkRun)?.status === "running"));
  const roster = rosterFor(project.mode);
  const team = buildTeamStatus(roster, entries, {
    running, verificationRunning, verification: quality?.status === "error" ? "failed" : quality?.outcome,
    checksPassed: delivery?.checksPassed,
  });
  const report = parseReport(quality?.report ?? null);
  const { status, stage, error } = run ?? checkRun ?? {};
  return {
    ...team, roster, runs: choices, selected: selected ?? null,
    running, queued: Boolean(activeJob && !running && activity.queued && !requested),
    status: running ? "running"
      : status === "running" || quality?.status === "running" ? "interrupted"
        : reply?.type === "QUESTION" ? "waiting"
          : reply?.type === "PARTIAL" ? "partial"
            : quality?.status === "error" || reply?.type === "ERROR" ? "failed"
              : reply?.type === "CANCELLED" ? "cancelled"
                : status ?? (quality || delivery ? "completed" : selected ? "recorded" : "empty"),
    stage: verificationRunning ? quality?.stage : running ? stage : null,
    note: error || (reply?.type === "ERROR" || reply?.type === "QUESTION" || reply?.type === "PARTIAL" ? reply.content.slice(0, 500) : null),
    traceId: hasTrace ? traceId ?? null : null,
    revision: revision?.generation ?? null,
    verification: quality && {
      id: quality.id, generation: quality.generation, status: quality.status, outcome: quality.outcome,
      stage: quality.stage, error: quality.error, completedAt: quality.completedAt,
      passed: quality.passed, failed: quality.failed, skipped: quality.skipped, errored: quality.errored,
      blocking: quality.blocking, warnings: quality.warnings,
      checks: (report?.checks ?? []).slice(0, 100).map(({ id, name, status, severity, message, route, file, skippedReason }) =>
        ({ id, name, status, severity, message: message.slice(0, 400), route, file, skippedReason })),
      attempts: quality.attempts.map(({ filesChanged, ...attempt }) => ({
        ...attempt, filesChanged: fileList(filesChanged),
      })),
    },
    delivery: delivery && { ...delivery, checksOutput: delivery.checksOutput?.slice(0, 2400) },
  };
}

function fileList(value: string): string[] {
  try {
    const files: unknown = JSON.parse(value);
    return Array.isArray(files) ? files.filter((file): file is string => typeof file === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}
