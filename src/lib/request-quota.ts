import prisma from "./db";
import { currentRunId } from "./run-context";

/**
 * How many model requests are left today, and how many a build usually takes.
 *
 * OpenRouter's free models allow 50 requests a day on an account that has
 * never bought credit (1,000 once it has), and a website build used 20-40 of
 * them. A second build of the day could stop at turn 12 with "429" and
 * nothing to show for it, which reads as Pixe being broken rather than the
 * allowance being spent. So every request to a hosted provider is counted
 * here, per day and per run, and the composer warns before starting a build
 * that the rest of the day's allowance probably cannot finish.
 *
 * The counts live in the Usage table (key, points, expire), which billing
 * left behind unused: one row per provider host and UTC day, and one per run.
 * Counting is best effort - a request is never delayed or failed over it.
 */

/** Requests a build is assumed to need before this machine has measured any. */
export const DEFAULT_REQUESTS_PER_RUN: Record<string, number> = {
  "website-polished": 35,
  "website-fast": 18,
  repo: 25,
  chat: 1,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const RUN_KEY_PREFIX = "runreq:";
const day = (d = new Date()) => d.toISOString().slice(0, 10);
const dayKey = (host: string, free: boolean, d = new Date()) => `req:${host}:${day(d)}:${free ? "free" : "paid"}`;

/** Which run kind ("website-fast", "repo", ...) a run id belongs to - looked up once per run. */
const runKinds = new Map<string, Promise<string | null>>();

function runKind(runId: string): Promise<string | null> {
  let kind = runKinds.get(runId);
  if (!kind) {
    kind = (async () => {
      const run = await prisma.run.findUnique({ where: { id: runId }, select: { kind: true, projectId: true } });
      if (!run) return null;
      if (run.kind !== "website") return run.kind;
      const project = await prisma.project.findUnique({ where: { id: run.projectId }, select: { speed: true } });
      return `website-${project?.speed === "fast" ? "fast" : "polished"}`;
    })().catch(() => null);
    runKinds.set(runId, kind);
    if (runKinds.size > 500) runKinds.delete(runKinds.keys().next().value as string);
  }
  return kind;
}

async function bump(key: string, expire: Date): Promise<void> {
  await prisma.usage.upsert({
    where: { key },
    create: { key, points: 1, expire },
    update: { points: { increment: 1 } },
  });
}

/** Whether a request body names a free model - OpenRouter marks them ":free". */
export function isFreeModelRequest(body: unknown): boolean {
  if (typeof body !== "string") return false;
  try {
    const parsed = JSON.parse(body) as { model?: unknown; models?: unknown };
    const ids = [parsed.model, ...(Array.isArray(parsed.models) ? parsed.models : [])].filter((m): m is string => typeof m === "string");
    return ids.length > 0 && ids.every((m) => m.endsWith(":free"));
  } catch {
    return false;
  }
}

/** Called by the provider throttle for every request it sends. Never throws. */
export function noteModelRequest(url: string, body: unknown): void {
  void (async () => {
    try {
      const host = new URL(url).host;
      const now = new Date();
      await bump(dayKey(host, isFreeModelRequest(body), now), new Date(now.getTime() + 3 * DAY_MS));
      const runId = currentRunId();
      if (runId) {
        const kind = await runKind(runId);
        // Its expiry is set from the first request, so ordering by it puts the newest runs first.
        if (kind) await bump(`${RUN_KEY_PREFIX}${kind}:${runId}`, new Date(now.getTime() + 30 * DAY_MS));
      }
    } catch (e) {
      console.warn("[quota] could not count a request:", (e as Error)?.message);
    }
  })();
}

/** Requests sent to a host today (UTC), split by free and paid models. */
export async function requestsToday(host: string): Promise<{ free: number; paid: number }> {
  const rows = await prisma.usage.findMany({ where: { key: { in: [dayKey(host, true), dayKey(host, false)] } } });
  const get = (free: boolean) => rows.find((r) => r.key === dayKey(host, free))?.points ?? 0;
  return { free: get(true), paid: get(false) };
}

/** The typical number of requests per run of each kind: the median of the last few measured, or a default. */
export async function requestsPerRun(): Promise<Record<string, number>> {
  const rows = await prisma.usage.findMany({
    where: { key: { startsWith: RUN_KEY_PREFIX }, OR: [{ expire: null }, { expire: { gt: new Date() } }] },
    orderBy: { expire: "desc" },
    take: 200,
  });
  const out: Record<string, number> = { ...DEFAULT_REQUESTS_PER_RUN };
  for (const kind of Object.keys(DEFAULT_REQUESTS_PER_RUN)) {
    // Runs that sent a handful of requests were refused or stopped early; they say nothing about a full build.
    const counts = rows
      .filter((r) => r.key.startsWith(`${RUN_KEY_PREFIX}${kind}:`))
      .map((r) => r.points)
      .filter((n) => kind === "chat" || n >= 5)
      .slice(0, 7);
    if (counts.length >= 2) {
      const sorted = [...counts].sort((a, b) => a - b);
      out[kind] = sorted[Math.floor(sorted.length / 2)];
    }
  }
  return out;
}

export interface QuotaStatus {
  /** False when the provider has no daily request allowance worth tracking (local, or a paid key). */
  tracked: boolean;
  provider: string;
  usedToday: number;
  /** The day's allowance, when known or reasonably assumed. */
  dailyLimit: number | null;
  remaining: number | null;
  /** Where the limit came from. */
  limitSource: "provider" | "assumed" | null;
  perRun: Record<string, number>;
  resetsAt: string;
}

/** OpenRouter's own word on the key: free tier or not. Cached, since it changes rarely. */
const keyInfoCache = new Map<string, { at: number; freeTier: boolean | null }>();

async function openRouterFreeTier(baseUrl: string, apiKey: string): Promise<boolean | null> {
  const cached = keyInfoCache.get(apiKey);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.freeTier;
  let freeTier: boolean | null = null;
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/key`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const body = (await res.json()) as { data?: { is_free_tier?: boolean } };
      freeTier = typeof body.data?.is_free_tier === "boolean" ? body.data.is_free_tier : null;
    }
  } catch {
    freeTier = null;
  }
  keyInfoCache.set(apiKey, { at: Date.now(), freeTier });
  return freeTier;
}

export async function quotaStatus(config: {
  provider: string;
  baseUrl: string;
  apiKeys: string[];
  models: string[];
}): Promise<QuotaStatus> {
  const perRun = await requestsPerRun();
  const tomorrow = new Date(`${day()}T00:00:00.000Z`).getTime() + DAY_MS;
  const base = { provider: config.provider, perRun, resetsAt: new Date(tomorrow).toISOString() };

  const usesFreeModels = config.models.some((m) => m.split(",").every((id) => id.trim().endsWith(":free")));
  if (config.provider !== "openrouter" || !usesFreeModels) {
    return { ...base, tracked: false, usedToday: 0, dailyLimit: null, remaining: null, limitSource: null };
  }

  let host = "openrouter.ai";
  try {
    host = new URL(config.baseUrl).host;
  } catch {
    // The default host.
  }
  const used = (await requestsToday(host)).free;
  // The allowance is per account; with several keys it is assumed they share one.
  const freeTier = config.apiKeys[0] ? await openRouterFreeTier(config.baseUrl, config.apiKeys[0]) : null;
  const dailyLimit = freeTier === false ? 1000 : 50;
  return {
    ...base,
    tracked: true,
    usedToday: used,
    dailyLimit,
    remaining: Math.max(0, dailyLimit - used),
    limitSource: freeTier === null ? "assumed" : "provider",
  };
}
