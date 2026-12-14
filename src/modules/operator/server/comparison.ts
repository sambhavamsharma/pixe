import { createHash } from "node:crypto";
import { z } from "zod";

import { connectSandbox, getSandboxUrl, IS_LOCAL_SANDBOX, workspaceIsSeeded } from "@/inngest/sandbox";
import { launchBrowser } from "@/lib/browser";
import { manifestOf, readWorkspaceFiles } from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { QUALITY_ARTIFACT_NAME, saveQualityScreenshot } from "@/lib/quality-artifacts";
import { routesFromFiles } from "@/lib/routes";
import { previewReviewPrefix } from "../spec";

export const comparisonDevices = ["desktop", "mobile"] as const;
export type ComparisonDevice = typeof comparisonDevices[number];
const dimensions = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const artifact = z.object({ name: z.string().regex(QUALITY_ARTIFACT_NAME), hash: z.string().regex(/^[a-f0-9]{64}$/) });
const safeRoute = /^\/(?:[\w.-]+\/)*[\w.-]*$/;
const snapshotSchema = z.object({
  generation: z.number().int().nonnegative(), capturedAt: z.iso.datetime(), origin: z.url(),
  files: z.record(z.string(), z.string()), allPaths: z.array(z.string().regex(safeRoute)).optional(), routes: z.array(z.object({
    path: z.string().regex(safeRoute), desktop: artifact.optional(), mobile: artifact.optional(),
  })),
});
const comparisonSchema = z.object({ before: snapshotSchema.optional(), after: snapshotSchema.optional(), notice: z.string().optional() });
type Snapshot = z.infer<typeof snapshotSchema>;

export function readComparison(raw: string | null) {
  try {
    const decoded = JSON.parse(raw ?? "null") as { comparison?: unknown } | null;
    return comparisonSchema.safeParse(decoded?.comparison).data ?? null;
  } catch { return null; }
}

function localOrigin(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) && parsed.port ? parsed.origin : null;
  } catch { return null; }
}

const isRoute = (route: string) => safeRoute.test(route) && route.split("/").every((part) => part !== "." && part !== "..");

async function capture(projectId: string, generation: number, baseline?: Snapshot): Promise<Snapshot | null> {
  if (!IS_LOCAL_SANDBOX || !await workspaceIsSeeded(projectId)) return null;
  const sandbox = await connectSandbox(`local:${projectId}`, projectId);
  const origin = localOrigin(getSandboxUrl(sandbox));
  if (!origin) return null;
  const files = await readWorkspaceFiles(sandbox);
  const manifest = manifestOf(files);
  const routes = routesFromFiles(files).filter(({ path }) => isRoute(path)).map(({ path }) => path);
  const changed = routesFromFiles(Object.fromEntries(Object.entries(files).filter(([name]) => baseline && baseline.files[name] !== manifest[name]))).map(({ path }) => path);
  const paths = [...new Set([...changed.filter((path) => routes.includes(path)), ...routes])].slice(0, 8);
  const browser = await launchBrowser();
  if (!browser) return null;
  const result: Snapshot["routes"] = paths.map((path) => ({ path }));
  const deadline = Date.now() + 50_000;
  try {
    await Promise.all(comparisonDevices.map(async (device) => {
      const context = await browser.newContext({ viewport: dimensions[device], reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false });
      try {
        await context.routeWebSocket("**/*", (socket) => socket.close());
        await context.route("**/*", async (request) => {
          const req = request.request();
          if (new URL(req.url()).origin !== origin || !["GET", "HEAD"].includes(req.method())) await request.abort();
          else await request.continue();
        });
        const page = await context.newPage();
        for (const item of result) {
          if (Date.now() >= deadline) break;
          try {
            const response = await page.goto(`${origin}${item.path}`, { waitUntil: "load", timeout: Math.min(18_000, Math.max(1, deadline - Date.now())) });
            if (!response?.ok() || new URL(page.url()).origin !== origin) continue;
            const png = await page.screenshot({ animations: "disabled", timeout: 5_000, style: "nextjs-portal { display: none !important; }" });
            const name = await saveQualityScreenshot(png);
            if (name) item[device] = { name, hash: createHash("sha256").update(png).digest("hex") };
          } catch { /* Leave this device capture absent when the route did not settle. */ }
        }
      } finally { await context.close(); }
    }));
  } finally { await browser.close(); }
  return { generation, capturedAt: new Date().toISOString(), origin, files: manifest, allPaths: routes, routes: result };
}

export async function captureOperatorRevision(jobId: string, side: "before" | "after") {
  if (!IS_LOCAL_SANDBOX) return;
  const work = await prisma.operatorWork.findUnique({ where: { websiteJobId: jobId }, include: { operator: { select: { ownerId: true, projectId: true } } } });
  if (!work || work.status !== "working" || (!work.websiteBrief && !work.sourceKey?.startsWith(previewReviewPrefix))) return;
  const project = await prisma.project.findFirst({ where: { id: work.operator.projectId, userId: work.operator.ownerId, mode: "website" }, select: { id: true, generation: true } });
  const job = project && await prisma.job.findFirst({ where: { id: jobId, projectId: project.id, stopRequested: false }, select: { id: true } });
  if (!job || !project) return;
  const plan = z.object({ generation: z.number().optional(), baseGeneration: z.number().optional() }).safeParse(JSON.parse(work.plan ?? "null")).data;
  const expected = work.websiteBrief && plan?.baseGeneration !== undefined ? plan.baseGeneration + 1 : plan?.generation;
  if (expected !== project.generation) return;

  let comparison: z.infer<typeof comparisonSchema> = readComparison(work.observation) ?? {};
  if (side === "after" && !work.websiteBrief) {
    const earlier = await prisma.operatorWork.findMany({ where: { operatorId: work.operatorId, id: { not: work.id }, websiteJobId: { not: null }, observation: { not: null }, status: { in: ["verified", "escalated"] } }, orderBy: { updatedAt: "desc" }, take: 25, select: { observation: true } });
    const snapshots = earlier.flatMap(({ observation }) => {
      const past = readComparison(observation)?.after;
      return past && past.generation < expected && past.routes.some(({ desktop, mobile }) => desktop || mobile) ? [past] : [];
    });
    comparison = { ...comparison, before: snapshots.sort((left, right) => right.generation - left.generation || right.capturedAt.localeCompare(left.capturedAt))[0] };
  }
  const generation = side === "before" ? expected - 1 : expected;
  if (generation < 0) return;
  const snapshot = await capture(project.id, generation, comparison.before).catch(() => null);
  if (snapshot) comparison[side] = snapshot;
  else comparison.notice = side === "before" ? "A previous preview capture was unavailable when this task began." : "The resulting preview could not be captured.";
  await prisma.$transaction(async (db) => {
    const stillOwned = await db.project.findFirst({ where: { id: project.id, generation: expected, userId: work.operator.ownerId }, select: { id: true } });
    const stillRunning = await db.job.findFirst({ where: { id: jobId, projectId: project.id, stopRequested: false }, select: { id: true } });
    if (stillOwned && stillRunning) await db.operatorWork.updateMany({ where: { id: work.id, websiteJobId: jobId, status: "working" }, data: { observation: JSON.stringify({ comparison }) } });
  });
}

export function describeComparison(raw: string | null, currentGeneration: number) {
  const comparison = readComparison(raw);
  if (!comparison) return null;
  const { before, after, notice } = comparison;
  const previous = new Map(before?.routes.map((route) => [route.path, route]));
  const current = new Map(after?.routes.map((route) => [route.path, route]));
  const files = before && after ? [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter((name) => before.files[name] !== after.files[name]) : [];
  const changedRoutes = new Set(routesFromFiles(Object.fromEntries(files.map((name) => [name, ""]))).map(({ path }) => path));
  const liveOrigin = after?.generation === currentGeneration ? localOrigin(after.origin) : null;
  const routePaths = [...new Set([...previous.keys(), ...current.keys(), ...changedRoutes])];
  const routes = routePaths.map((path) => {
    const earlier = previous.get(path), later = current.get(path);
    const differs = comparisonDevices.some((device) => earlier?.[device] && later?.[device] && earlier[device].hash !== later[device].hash);
    const liveHref = liveOrigin && (later || after?.allPaths?.includes(path)) && isRoute(path) ? `${liveOrigin}${path}` : null;
    return { path, before: earlier, after: later, changed: differs || changedRoutes.has(path), liveHref };
  });
  return { notice, beforeRevision: before?.generation, afterRevision: after?.generation, routes: routes.sort((a, b) => Number(b.changed) - Number(a.changed)), files };
}
