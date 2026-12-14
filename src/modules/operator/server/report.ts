import { createHash } from "node:crypto";
import { z } from "zod";

import type { Operator, OperatorWork } from "@/generated/client";
import { localClock } from "../spec";
import { requireOperator, type Tx } from "./store";

const jobSchema = z.object({ id: z.string(), kind: z.string(), status: z.string() });
const verificationSchema = z.object({ id: z.string(), outcome: z.string().nullable(), blocking: z.number() });

export const observationSchema = z.object({
  goals: z.array(z.object({ statement: z.string(), value: z.number().nullable(), target: z.number() })),
  job: jobSchema.nullable(),
  verification: verificationSchema.nullable(),
  projectId: z.string(),
  observedAt: z.iso.datetime(),
  evidence: z.object({
    fingerprint: z.string(),
    generation: z.number(),
    verificationGeneration: z.number().nullable(),
    latestJob: jobSchema.nullable(),
    failures: z.array(jobSchema),
  }).optional(), // Reports saved before evidence versioning can still be opened.
});
type Observation = z.infer<typeof observationSchema>;

const focusLabels = { readiness: "Release readiness", failures: "Failure triage", goals: "Goal progress" } as const;
type Focus = keyof typeof focusLabels;

function requestedFocus(text: string): Focus | undefined {
  if (/\bfail(?:ures?|ed|ing)\b|\btriage\b|\bblockers?\b/i.test(text)) return "failures";
  if (/\breleases?\b|\breadiness\b|\bgo\/no-go\b|\bship(?:ping)?\b/i.test(text)) return "readiness";
  if (/\bgoals?\b|\bmetrics?\b|\btargets?\b|\bmonthly\b/i.test(text)) return "goals";
}

export async function readReportEvidence(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const projectId = operator.projectId;
  const project = await db.project.findFirst({
    where: { id: projectId, userId: operator.ownerId }, select: { generation: true },
  });
  requireOperator(project, "The owner lost access to the scoped project.", "FORBIDDEN");

  const completedJobs = { projectId, finishedAt: { lte: now }, status: { in: ["done", "failed"] } };
  const completedChecks = { projectId, status: "completed", completedAt: { lte: now } };
  const jobFields = { id: true, kind: true, status: true, finishedAt: true } as const;
  const checkFields = { id: true, outcome: true, blocking: true, generation: true, completedAt: true } as const;
  const checksByRecency = [{ completedAt: "desc" }, { id: "desc" }] as const;
  const [latestJob, targetJob, failures, currentVerification] = await Promise.all([
    db.job.findFirst({ where: completedJobs, orderBy: [{ finishedAt: "desc" }, { id: "desc" }], select: jobFields }),
    work.sourceRef ? db.job.findFirst({ where: { ...completedJobs, id: work.sourceRef }, select: jobFields }) : null,
    db.job.findMany({
      where: { ...completedJobs, status: "failed" },
      orderBy: [{ finishedAt: "desc" }, { id: "desc" }], take: 5, select: jobFields,
    }),
    db.qualityRun.findFirst({
      where: { ...completedChecks, generation: project.generation }, orderBy: [...checksByRecency], select: checkFields,
    }),
  ]);
  const verification = currentVerification ?? await db.qualityRun.findFirst({
    where: completedChecks, orderBy: [...checksByRecency], select: checkFields,
  });
  const job = work.sourceRef ? targetJob : latestJob;
  const fingerprint = createHash("sha256").update(JSON.stringify({
    projectId, generation: project.generation, job, latestJob, failures, verification,
  })).digest("hex");

  return {
    job, verification,
    evidence: {
      fingerprint, generation: project.generation, verificationGeneration: verification?.generation ?? null, latestJob, failures,
    },
  };
}

function releaseVerdict(observation: Observation) {
  const { evidence, verification } = observation;
  if (!verification) return "HOLD — no completed verification is available.";
  if (evidence && evidence.verificationGeneration !== evidence.generation) {
    return "HOLD — the available verification is for an earlier project revision.";
  }
  if (verification.blocking > 0 || verification.outcome === "failed") {
    return `HOLD — verification failed or reported ${verification.blocking} blocking findings.`;
  }
  if (evidence?.latestJob?.status === "failed") return "HOLD — the latest project job failed. Review its findings and rerun verification.";
  if (verification.outcome === "verified") return "READY FOR OWNER REVIEW — the current verification passed.";
  return "REVIEW REQUIRED — verification is incomplete or includes warnings.";
}

export async function draftReport(db: Tx, operator: Operator, work: OperatorWork, now: Date) {
  const observation = observationSchema.parse(JSON.parse(work.observation!));
  const feedback = work.revisionNote ?? "";
  const focus = requestedFocus(feedback) ?? requestedFocus(work.title) ?? requestedFocus(operator.mission) ?? "goals";
  const concise = /\b(?:concise|shorter|brief|briefly|summary only)\b/i.test(feedback);
  const { evidence, verification } = observation;
  const failureLines = evidence?.failures.map((job) => `Failed Pixie job ${job.id} (${job.kind}).`) ?? [];
  const job = observation.job
    ? `Pixie job ${observation.job.id} (${observation.job.kind}): ${observation.job.status}.`
    : "No completed project job is available.";
  const check = verification
    ? `Verification ${verification.id}: ${verification.outcome ?? "outcome unavailable"}, ${verification.blocking} blocking findings.`
    : "No completed verification is available. Run a project verification to establish a baseline.";
  const goals = observation.goals.map((goal) => `${goal.statement}: ${goal.value ?? "unavailable"} / ${goal.target}.`);
  const capabilities: string[] = JSON.parse(operator.capabilities);
  const sections = focus === "failures"
    ? [failureLines.length ? `${failureLines.length} recent failed job records reviewed (up to five).` : "No recent failed job was found.", ...failureLines, check, releaseVerdict(observation)]
    : focus === "readiness"
      ? [releaseVerdict(observation), job, check, ...(!concise ? goals : [])]
      : [...goals, ...(!concise ? [job, check] : [])];
  if (capabilities.includes("releaseReadiness") && focus === "goals") sections.push(releaseVerdict(observation));
  if (capabilities.includes("failureTriage") && focus !== "failures") {
    sections.push(...(failureLines.length ? ["Recent failures to investigate:", ...failureLines] : ["No recent failed job was found."]));
  }
  if (capabilities.includes("goalPacing")) {
    const clock = localClock(now, operator.timezone);
    const localDate = new Date(`${clock.day}T00:00:00Z`);
    const monthDays = new Date(Date.UTC(localDate.getUTCFullYear(), localDate.getUTCMonth() + 1, 0)).getUTCDate();
    const elapsed = localDate.getUTCDate() / monthDays;
    const behind = observation.goals.filter(({ value, target }) => value !== null && value / target < elapsed);
    sections.push(behind.length ? `Behind monthly pace: ${behind.map(({ statement }) => statement).join("; ")}.` : "Measured goals are on pace for the month.");
  }
  const notes = concise ? [] : await db.operatorMemory.findMany({
    where: { operatorId: operator.id, status: "verified", sensitivity: "internal", expiresAt: { gt: now }, kind: { in: ["fact", "instruction"] } },
    orderBy: { updatedAt: "desc" }, take: 3, select: { content: true },
  });
  return [
    `${operator.name} · ${work.title}`,
    focusLabels[focus],
    `Evidence collected ${observation.observedAt.slice(0, 10)}.`,
    ...sections,
    ...notes.map(({ content }) => `Owner-confirmed context: ${content}`),
    `Source: /projects/${operator.projectId}`,
  ].join("\n");
}
