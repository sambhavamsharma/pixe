import { checkpointVersionMetadata, WEBSITE_VERSION_KINDS } from "@/lib/checkpoints";
import prisma from "@/lib/db";

const PAGE_SIZE = 15;
const byNewest = [{ createdAt: "desc" }, { id: "desc" }] as const;

export async function websiteVersions(input: {
  projectId: string;
  ownerId: string;
  currentGeneration: number;
  stableCheckpointId: string | null;
  before?: number;
  atOrBefore?: number;
}) {
  const { projectId, before, atOrBefore } = input;
  const revisions = await prisma.checkpoint.groupBy({
    by: ["generation"],
    where: {
      projectId,
      kind: { in: WEBSITE_VERSION_KINDS },
      generation: { lt: before, lte: atOrBefore },
    },
    orderBy: { generation: "desc" },
    take: PAGE_SIZE + 1,
  });
  const entries = await Promise.all(revisions.slice(0, PAGE_SIZE).map(async ({ generation }) => {
    const scope = { projectId, generation };
    const [latest, saved] = await Promise.all([
      prisma.checkpoint.findFirstOrThrow({ where: { ...scope, kind: { in: WEBSITE_VERSION_KINDS } }, orderBy: [...byNewest] }),
      prisma.checkpoint.findFirst({ where: { ...scope, kind: "version" }, orderBy: [...byNewest] }),
    ]);
    return { latest, saved, metadata: checkpointVersionMetadata(saved?.manifest ?? latest.manifest) };
  }));
  const [checks, work, stable] = await Promise.all([
    prisma.qualityRun.findMany({
      where: { projectId, id: { in: entries.flatMap(({ latest }) => latest.runId ? [latest.runId] : []) } },
      select: { id: true, outcome: true, completedAt: true, passed: true, blocking: true, warnings: true, skipped: true },
    }),
    prisma.operatorWork.findMany({
      where: {
        operator: { projectId, ownerId: input.ownerId },
        websiteJobId: { in: entries.flatMap(({ metadata }) => metadata?.operatorJobId ? [metadata.operatorJobId] : []) },
      },
      select: { id: true, operatorId: true, websiteJobId: true, operator: { select: { name: true } } },
    }),
    input.stableCheckpointId
      ? prisma.checkpoint.findFirst({ where: { id: input.stableCheckpointId, projectId }, select: { id: true, generation: true } })
      : null,
  ]);
  const checkById = new Map(checks.map((run) => [run.id, run]));
  const workByJob = new Map(work.map((task) => [task.websiteJobId, task]));
  const restoredFrom = await prisma.checkpoint.findMany({
    where: { projectId, id: { in: entries.flatMap(({ metadata }) => metadata?.restoredFrom ? [metadata.restoredFrom] : []) } },
    select: { id: true, generation: true },
  });
  const restoredGeneration = new Map(restoredFrom.map((checkpoint) => [checkpoint.id, checkpoint.generation]));
  return {
    versions: entries.map(({ latest, saved, metadata }) => {
      const check = latest.runId ? checkById.get(latest.runId) : undefined;
      const task = metadata?.operatorJobId ? workByJob.get(metadata.operatorJobId) : undefined;
      const outcome = check?.outcome ?? (latest.kind === "known-good" ? "verified" : latest.kind === "build" ? "unverified" : null);
      const restored = metadata?.restoredFrom ? restoredGeneration.get(metadata.restoredFrom) : undefined;
      return {
        id: latest.id, generation: latest.generation, fileCount: latest.fileCount,
        title: saved?.label ?? "Website revision",
        request: metadata?.request, createdAt: saved?.createdAt ?? latest.createdAt,
        includesAssets: checkpointVersionMetadata(latest.manifest)?.assets ?? false,
        stable: latest.id === stable?.id,
        current: latest.generation === input.currentGeneration,
        outcome, check, restored,
        operator: task ? { name: task.operator.name, href: `/operators/${task.operatorId}/work/${task.id}` } : null,
      };
    }),
    stable,
    nextCursor: revisions.length > PAGE_SIZE ? revisions[PAGE_SIZE - 1].generation : undefined,
  };
}
