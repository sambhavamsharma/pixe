import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { tempDir, useTempDatabase } from "@/test/helpers";

/*
 * API-key failover, through the real entry point (runProjectTask) with no real
 * keys and no network.
 *
 * Everything except the network is the production code path: the provider
 * throttle (which is what turns a 429 or 401 into an error at all - agent-kit
 * never checks res.ok), agent-kit's model call, the chat runner's status
 * parsing, the key pool and the failover loop in src/agent/index.ts. Only
 * fetch is replaced, by a fake provider that answers according to which key
 * is in the Authorization header.
 *
 * Read at module load by the throttle, so set before anything imports it.
 */
process.env.PROVIDER_MIN_INTERVAL_MS = "0";
process.env.PROVIDER_MAX_RETRIES = "1";
process.env.PIXE_CHECKPOINT_DIR = tempDir("failover-blobs");
process.env.SANDBOX_PROVIDER = "local";

let prisma: typeof import("@/lib/db").default;
let runProjectTask: typeof import("./index").runProjectTask;
let poolStatus: typeof import("@/lib/key-pool").poolStatus;

beforeAll(async () => {
  useTempDatabase();
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.MODEL_PROVIDER;
  prisma = (await import("@/lib/db")).default;
  ({ runProjectTask } = await import("./index"));
  ({ poolStatus } = await import("@/lib/key-pool"));
}, 180_000);

afterEach(() => vi.unstubAllGlobals());

type Behaviour = "daily-cap" | "rate-limit" | "bad-key" | "no-credit" | "ok";

/** Every completion request the fake provider saw, by key, in order. */
let completions: string[] = [];

const completion = (text: string) =>
  new Response(
    JSON.stringify({
      id: "x",
      object: "chat.completion",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const failure = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { message, code: status } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/**
 * A fake OpenAI-compatible provider. Metadata requests (the key check, the
 * capability check) succeed for every key, which is the realistic case: a key
 * whose daily allowance is spent still answers OpenRouter's /key with 200, so
 * only a real completion reveals it.
 */
function fakeProvider(byKey: Record<string, Behaviour>, opts: { rejectedAtCheck?: string[] } = {}) {
  completions = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const key = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");

    if (!url.includes("/chat/completions")) {
      if (opts.rejectedAtCheck?.includes(key)) return failure(401, "User not found.");
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }

    completions.push(key);
    switch (byKey[key]) {
      case "daily-cap":
        return failure(429, "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day");
      case "rate-limit":
        // A short window: worth one quick retry, then the next key.
        return failure(429, "Rate limit exceeded, slow down.", { "retry-after": "0.01" });
      case "bad-key":
        return failure(401, "User not found.");
      case "no-credit":
        return failure(402, "This request requires more credits.");
      case "ok":
        return completion(`Hello from ${key}`);
      default:
        return failure(500, `unexpected key ${key}`);
    }
  });

  vi.stubGlobal("fetch", fake);
  // The throttle wraps fetch once per process. Re-arm it so it wraps THIS
  // fake - otherwise a test after the first would run with no throttle in the
  // path, and a 429 would never become an error at all.
  globalThis.__pixeThrottleInstalled = false;
  return fake;
}

async function chatProject(userId: string, keys: string[], baseUrl = "https://fake-llm.test/v1") {
  await prisma.settings.create({
    data: {
      userId,
      provider: "custom",
      baseUrl,
      apiKeys: keys.join("\n"),
      reasoningModel: "fake-model",
      codingModel: "fake-model",
      utilityModel: "fake-model",
    },
  });
  return prisma.project.create({
    data: {
      name: "t",
      userId,
      mode: "chat",
      messages: { create: { role: "USER", type: "RESULT", content: "hello" } },
    },
  });
}

const assistantMessages = (projectId: string) =>
  prisma.message.findMany({
    where: { projectId, role: "ASSISTANT" },
    orderBy: { createdAt: "asc" },
    select: { type: true, content: true },
  });

describe("API key failover", () => {
  it("moves past a spent key and a revoked key to one that works", async () => {
    const keys = ["k1-daily-cap", "k1-revoked", "k1-good"];
    fakeProvider({ "k1-daily-cap": "daily-cap", "k1-revoked": "bad-key", "k1-good": "ok" });
    const p = await chatProject("user-1", keys);

    const result = (await runProjectTask({ projectId: p.id, value: "hello" })) as { ok?: boolean };

    expect(result.ok).not.toBe(false);
    // Each key was tried exactly once, in the order the user gave them.
    expect(completions).toEqual(["k1-daily-cap", "k1-revoked", "k1-good"]);

    // The user is left with the answer - not with the errors of the attempts
    // that were superseded.
    const msgs = await assistantMessages(p.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ type: "RESULT", content: "Hello from k1-good" });

    // The two bad keys are resting; the good one is not.
    const pool = poolStatus(keys);
    expect(pool.available).toBe(1);
    expect(pool.resting.map((r) => r.label).sort()).toEqual(["…-cap", "…oked"].sort());
  }, 120_000);

  it("remembers rested keys, so the next run goes straight to the working one", async () => {
    const keys = ["k2-spent", "k2-good"];
    fakeProvider({ "k2-spent": "daily-cap", "k2-good": "ok" });
    const p = await chatProject("user-2", keys);

    await runProjectTask({ projectId: p.id, value: "hello" });
    expect(completions).toEqual(["k2-spent", "k2-good"]);

    // Second run: the spent key is still resting and is not asked again.
    fakeProvider({ "k2-spent": "daily-cap", "k2-good": "ok" });
    await prisma.message.create({ data: { projectId: p.id, role: "USER", type: "RESULT", content: "again" } });
    await runProjectTask({ projectId: p.id, value: "again" });
    expect(completions).toEqual(["k2-good"]);
  }, 120_000);

  it("gives a short rate limit one retry on the same key before moving on", async () => {
    const keys = ["k3-busy", "k3-good"];
    fakeProvider({ "k3-busy": "rate-limit", "k3-good": "ok" });
    const p = await chatProject("user-3", keys);

    await runProjectTask({ projectId: p.id, value: "hello" });

    // PROVIDER_MAX_RETRIES=1: the first key is asked twice (the original and
    // one retry), then the run moves on rather than waiting it out.
    expect(completions).toEqual(["k3-busy", "k3-busy", "k3-good"]);
    const msgs = await assistantMessages(p.id);
    expect(msgs.at(-1)).toMatchObject({ type: "RESULT", content: "Hello from k3-good" });
  }, 120_000);

  it("stops after trying every key once, with one clear error, when none works", async () => {
    const keys = ["k4-a", "k4-b", "k4-c"];
    fakeProvider({ "k4-a": "daily-cap", "k4-b": "no-credit", "k4-c": "bad-key" });
    const p = await chatProject("user-4", keys);

    const result = (await runProjectTask({ projectId: p.id, value: "hello" })) as { ok?: boolean; status?: string };

    expect(result.ok).toBe(false);
    // Bounded: one attempt per key, no loop.
    expect(completions).toEqual(["k4-a", "k4-b", "k4-c"]);
    const msgs = await assistantMessages(p.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].type).toBe("ERROR");
    const run = await prisma.run.findFirst({ where: { projectId: p.id } });
    expect(run?.status).toBe("failed");
    expect(poolStatus(keys).available).toBe(0);
  }, 120_000);

  it("refuses before any completion when the provider rejects every key", async () => {
    const keys = ["k5-a", "k5-b"];
    fakeProvider({ "k5-a": "ok", "k5-b": "ok" }, { rejectedAtCheck: ["k5-a", "k5-b"] });
    const p = await chatProject("user-5", keys);

    const result = (await runProjectTask({ projectId: p.id, value: "hello" })) as { reason?: string };

    expect(result.reason).toBe("key");
    expect(completions).toEqual([]);
  }, 120_000);

  /*
   * The key check already knows a key is revoked. Spending a whole attempt
   * rediscovering it is waste - and on a build, an attempt is a sandbox reset
   * and a turn of the network before the 401 arrives.
   */
  it("skips a key the pre-flight check already found revoked", async () => {
    const keys = ["k6-revoked", "k6-good"];
    fakeProvider({ "k6-revoked": "bad-key", "k6-good": "ok" }, { rejectedAtCheck: ["k6-revoked"] });
    const p = await chatProject("user-6", keys);

    await runProjectTask({ projectId: p.id, value: "hello" });

    expect(completions).toEqual(["k6-good"]);
  }, 120_000);

  /*
   * A provider on this machine - Ollama, Foundry, a LiteLLM proxy pooling
   * several upstream keys, any custom endpoint on localhost. The throttle used
   * to skip local URLs entirely, and with it the step that turns a non-OK
   * response into an error: agent-kit then parsed the 429/401 body as if it
   * were a completion, the runner saw no status, and failover never fired.
   */
  it("fails over for a provider on localhost too", async () => {
    const keys = ["k7-spent", "k7-good"];
    fakeProvider({ "k7-spent": "daily-cap", "k7-good": "ok" });
    const p = await chatProject("user-7", keys, "http://localhost:4999/v1");

    await runProjectTask({ projectId: p.id, value: "hello" });

    expect(completions).toEqual(["k7-spent", "k7-good"]);
    const msgs = await assistantMessages(p.id);
    expect(msgs.at(-1)).toMatchObject({ type: "RESULT", content: "Hello from k7-good" });
  }, 120_000);
});

/*
 * The Settings page is served by the web server; builds run in the worker.
 * Cooldowns used to live only in the worker's memory, so Settings showed
 * every key as available while the worker skipped the spent ones.
 */
describe("key cooldowns across processes", () => {
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("shows a cooldown another process recorded", async () => {
    const { sharedPoolStatus } = await import("@/lib/key-cooldowns");
    const { createHash } = await import("node:crypto");
    const key = "sk-or-from-the-worker-wxyz";
    // What the worker's listener writes - this process never rested the key.
    await prisma.usage.create({
      data: {
        key: "keyrest:" + createHash("sha256").update(key).digest("hex").slice(0, 24),
        points: 429,
        expire: new Date(Date.now() + 10 * 60_000),
      },
    });

    const status = await sharedPoolStatus([key, "sk-or-another-good-key-abcd"]);
    expect(status.available).toBe(1);
    expect(status.resting).toHaveLength(1);
    expect(status.resting[0].label).toBe("…wxyz");
    expect(status.resting[0].secondsLeft).toBeGreaterThan(590);
  });

  it("records a rest and clears it on recovery, never storing the key itself", async () => {
    const { installCooldownSharing } = await import("@/lib/key-cooldowns");
    const { markKeyFailed, markKeyOk } = await import("@/lib/key-pool");
    const { createHash } = await import("node:crypto");
    installCooldownSharing();
    const key = "sk-or-secret-value-1234567890";
    // Looked up by this key's own row - earlier tests in this file rest other
    // keys through the real runner, which shares their cooldowns too.
    const row = "keyrest:" + createHash("sha256").update(key).digest("hex").slice(0, 24);

    markKeyFailed(key, "402");
    await settle();
    expect(await prisma.usage.findUnique({ where: { key: row } })).toMatchObject({ points: 402 });
    // A hash, not the key: nothing in the table contains it.
    const all = await prisma.usage.findMany({ select: { key: true } });
    expect(all.every((r) => !r.key.includes("secret-value"))).toBe(true);

    markKeyOk(key);
    await settle();
    expect(await prisma.usage.findUnique({ where: { key: row } })).toBeNull();
  });

  it("ignores a cooldown that has already ended", async () => {
    const { sharedPoolStatus } = await import("@/lib/key-cooldowns");
    const { createHash } = await import("node:crypto");
    const key = "sk-or-expired-cooldown-efgh";
    await prisma.usage.create({
      data: {
        key: "keyrest:" + createHash("sha256").update(key).digest("hex").slice(0, 24),
        points: 429,
        expire: new Date(Date.now() - 1000),
      },
    });
    expect((await sharedPoolStatus([key])).available).toBe(1);
  });
});
