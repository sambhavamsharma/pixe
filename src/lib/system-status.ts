import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";

import prisma from "./db";
import { WORKER_STALE_MS } from "./jobs";

/**
 * What the /status page shows: is the worker alive, what is it doing, which
 * previews are up, and how much disk Pixe's runtime folders take. Each answer
 * comes from the thing itself - the heartbeat row, the port, the directory -
 * not from what some process remembers.
 */

const ROOT = process.cwd();

/** Whether something is listening on a local port. Quick: a refused connection fails at once. */
function listening(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Bytes under a directory, never following links: every workspace's
 * node_modules is a junction to the shared template's, and following them
 * counted the same few hundred megabytes once per project.
 */
async function sizeOf(dir: string, skip: RegExp = /^$/): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink() || skip.test(e.name)) continue;
      const p = path.join(current, e.name);
      if (e.isDirectory()) {
        // A junction reports as a directory on Windows; lstat tells them apart.
        const st = await fs.lstat(p).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        stack.push(p);
      } else {
        const st = await fs.stat(p).catch(() => null);
        if (st) total += st.size;
      }
    }
  }
  return total;
}

export interface DiskUsage {
  label: string;
  path: string;
  bytes: number;
}

const DISK_CACHE_MS = 60_000;
let diskCache: { at: number; value: DiskUsage[] } | null = null;

/** Sizes of the folders Pixe writes to at runtime. Cached for a minute - walking them takes a moment. */
export async function diskUsage(): Promise<DiskUsage[]> {
  if (diskCache && Date.now() - diskCache.at < DISK_CACHE_MS) return diskCache.value;
  const targets: { label: string; rel: string; skip?: RegExp }[] = [
    { label: "Project workspaces (code)", rel: ".local-sandbox/projects", skip: /^(node_modules|\.next)$/ },
    { label: "Project workspaces (build caches)", rel: ".local-sandbox/projects" },
    { label: "Saved versions", rel: ".checkpoints" },
    { label: "Uploads", rel: ".uploads" },
    { label: "Check screenshots", rel: ".quality" },
    { label: "Review screenshots", rel: ".critiques" },
    { label: "Repository checkouts", rel: ".workspaces", skip: /^node_modules$/ },
  ];
  const sizes = await Promise.all(targets.map((t) => sizeOf(path.join(ROOT, t.rel), t.skip)));
  const value: DiskUsage[] = targets.map((t, i) => ({ label: t.label, path: t.rel, bytes: sizes[i] }));
  // "Build caches" was measured with them included; report only the difference.
  value[1].bytes = Math.max(0, sizes[1] - sizes[0]);
  const db = await fs.stat(path.join(ROOT, "prisma", "dev.db")).catch(() => null);
  value.push({ label: "Database", path: "prisma/dev.db", bytes: db?.size ?? 0 });
  diskCache = { at: Date.now(), value };
  return value;
}

/** Every project with a preview port, and whether its server is up. */
export async function previews(): Promise<{ projectId: string; name: string | null; port: number; up: boolean }[]> {
  let ports: Record<string, number> = {};
  try {
    ports = JSON.parse(await fs.readFile(path.join(ROOT, ".local-sandbox", "ports.json"), "utf8")) as Record<string, number>;
  } catch {
    return [];
  }
  const entries = Object.entries(ports).filter(([, port]) => typeof port === "number");
  const [ups, projects] = await Promise.all([
    Promise.all(entries.map(([, port]) => listening(port))),
    prisma.project.findMany({ where: { id: { in: entries.map(([slug]) => slug) } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  return entries
    .map(([slug, port], i) => ({ projectId: slug, name: names.get(slug) ?? null, port, up: ups[i] }))
    .sort((a, b) => Number(b.up) - Number(a.up) || a.port - b.port);
}

export async function workers() {
  const rows = await prisma.workerHeartbeat.findMany({ orderBy: { heartbeatAt: "desc" }, take: 5 });
  return rows.map((w) => ({
    id: w.id,
    pid: w.pid,
    mode: w.mode,
    alive: Date.now() - w.heartbeatAt.getTime() < WORKER_STALE_MS,
    startedAt: w.startedAt,
    heartbeatAt: w.heartbeatAt,
    jobs: (() => {
      try {
        return (JSON.parse(w.jobs) as string[]).length;
      } catch {
        return 0;
      }
    })(),
  }));
}

export async function jobsOverview() {
  const since = new Date(Date.now() - 24 * 60 * 60_000);
  const [active, recentFailed, counts] = await Promise.all([
    prisma.job.findMany({ where: { status: { in: ["queued", "running", "background"] } }, orderBy: { createdAt: "asc" }, take: 50 }),
    prisma.job.findMany({ where: { status: "failed", finishedAt: { gt: since } }, orderBy: { finishedAt: "desc" }, take: 8 }),
    prisma.job.groupBy({ by: ["status"], where: { createdAt: { gt: since } }, _count: { _all: true } }),
  ]);
  const ids = [...new Set([...active, ...recentFailed].map((j) => j.projectId))];
  const names = new Map((await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const describe = (j: (typeof active)[number]) => ({
    id: j.id,
    projectId: j.projectId,
    projectName: names.get(j.projectId) ?? null,
    kind: j.kind,
    status: j.status,
    attempts: j.attempts,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    heartbeatAt: j.heartbeatAt,
    finishedAt: j.finishedAt,
    error: (() => {
      try {
        return (JSON.parse(j.error ?? "") as { message?: string }).message ?? null;
      } catch {
        return j.error;
      }
    })(),
  });
  return {
    active: active.map(describe),
    recentFailed: recentFailed.map(describe),
    last24h: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Record<string, number>,
  };
}

export function runtime() {
  const mem = process.memoryUsage();
  return {
    node: process.version,
    // `next start` runs with NODE_ENV=production; `next dev` without it.
    production: process.env.NODE_ENV === "production",
    auth: process.env.NEXT_PUBLIC_PIXE_AUTH === "clerk" ? "clerk" : "local",
    workerMode: process.env.PIXE_WORKER === "external" ? "external" : "inline",
    uptimeSeconds: Math.round(process.uptime()),
    rssBytes: mem.rss,
    sandbox: process.env.SANDBOX_PROVIDER ?? "local",
  };
}
