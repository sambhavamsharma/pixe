import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { tempDir, useTempDatabase } from "@/test/helpers";

/*
 * The local-model fallback: offered only when it would help, and - once the
 * user accepts - one message runs on the local model with nothing sent to
 * the cloud provider and nothing changed in Settings.
 */
process.env.PROVIDER_MIN_INTERVAL_MS = "0";
process.env.PIXE_CHECKPOINT_DIR = tempDir("fallback-blobs");
process.env.SANDBOX_PROVIDER = "local";

let prisma: typeof import("@/lib/db").default;
let runProjectTask: typeof import("./index").runProjectTask;
let localFallbackOffer: typeof import("@/lib/local-fallback").localFallbackOffer;
let resolveProviderConfig: typeof import("@/lib/providers").resolveProviderConfig;
let clearPolicyCache: typeof import("@/lib/model-policy").clearPolicyCache;

beforeAll(async () => {
  useTempDatabase();
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.MODEL_PROVIDER;
  prisma = (await import("@/lib/db")).default;
  ({ runProjectTask } = await import("./index"));
  ({ localFallbackOffer } = await import("@/lib/local-fallback"));
  ({ resolveProviderConfig } = await import("@/lib/providers"));
  ({ clearPolicyCache } = await import("@/lib/model-policy"));
}, 180_000);

beforeEach(() => clearPolicyCache());
afterEach(() => vi.unstubAllGlobals());

interface World {
  /** What OpenRouter's /key says about the key. */
  key: "ok" | "expired";
  /** null = Ollama is not running. */
  ollama: null | { name: string; tools: boolean; ctx: number }[];
}

let calls: { url: string; body?: unknown }[] = [];

function world(w: World) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      let body: unknown;
      try {
        body = init?.body ? JSON.parse(String(init.body)) : undefined;
      } catch {
        body = undefined;
      }
      calls.push({ url, body });

      if (url.includes("openrouter.ai") && url.endsWith("/key")) {
        return w.key === "ok"
          ? new Response(JSON.stringify({ data: {} }), { status: 200 })
          : new Response(JSON.stringify({ error: { message: "API key expired" } }), { status: 401 });
      }
      if (url.includes("openrouter.ai")) {
        return new Response(JSON.stringify({ error: { message: "must not be called" } }), { status: 500 });
      }
      if (url.startsWith("http://localhost:11434")) {
        if (!w.ollama) throw new TypeError("fetch failed: connect ECONNREFUSED 127.0.0.1:11434");
        if (url.endsWith("/api/tags")) {
          return new Response(JSON.stringify({ models: w.ollama.map((m) => ({ name: m.name })) }), { status: 200 });
        }
        if (url.endsWith("/api/show")) {
          const m = w.ollama.find((x) => x.name === (body as { model: string }).model);
          if (!m) return new Response(JSON.stringify({ error: "model not found" }), { status: 404 });
          return new Response(
            JSON.stringify({ capabilities: m.tools ? ["completion", "tools"] : ["completion"], parameters: `num_ctx ${m.ctx}` }),
            { status: 200 },
          );
        }
        if (url.endsWith("/chat/completions")) {
          const model = (body as { model: string }).model;
          return new Response(
            JSON.stringify({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `local answer from ${model}` } }] }),
            { status: 200 },
          );
        }
      }
      return new Response("{}", { status: 404 });
    }),
  );
  globalThis.__pixeThrottleInstalled = false;
}

const cloud = (keys = "sk-or-v1-expired-key-aaaa") =>
  resolveProviderConfig({ provider: "openrouter", apiKeys: keys, reasoningModel: "x", codingModel: "x" }, {});

const GOOD = [{ name: "pixe-qwen3:4b", tools: true, ctx: 16384 }];

describe("localFallbackOffer", () => {
  it("offers a verified local model when the cloud key is dead", async () => {
    world({ key: "expired", ollama: GOOD });
    const offer = await localFallbackOffer({ config: cloud("sk-or-v1-dead-1111"), mode: "website" });
    expect(offer).toMatchObject({ keysDead: true, available: true, model: "pixe-qwen3:4b" });
    // A build on a local model is told plainly what to expect.
    expect(offer.caution).toMatch(/much weaker/);
  });

  it("offers nothing while the cloud key works", async () => {
    world({ key: "ok", ollama: GOOD });
    const offer = await localFallbackOffer({ config: cloud("sk-or-v1-fine-2222"), mode: "website" });
    expect(offer).toEqual({ keysDead: false, available: false });
  });

  it("says Ollama is not running rather than offering nothing silently", async () => {
    world({ key: "expired", ollama: null });
    const offer = await localFallbackOffer({ config: cloud("sk-or-v1-dead-3333"), mode: "chat" });
    expect(offer).toMatchObject({ keysDead: true, available: false });
    expect(offer.remedy).toMatch(/ollama serve/);
  });

  it("does not offer a model that cannot call tools for a build", async () => {
    world({ key: "expired", ollama: [{ name: "qwen2.5-coder:7b", tools: false, ctx: 16384 }] });
    const offer = await localFallbackOffer({ config: cloud("sk-or-v1-dead-4444"), mode: "website" });
    expect(offer.available).toBe(false);
    expect(offer.reason).toMatch(/cannot call tools/);
  });

  it("offers nothing when the provider is already local", async () => {
    world({ key: "expired", ollama: GOOD });
    const offer = await localFallbackOffer({ config: resolveProviderConfig({ provider: "ollama" }, {}), mode: "chat" });
    expect(offer).toEqual({ keysDead: false, available: false });
  });
});

describe("running one message locally", () => {
  it("sends nothing to the cloud provider and leaves Settings alone", async () => {
    world({ key: "expired", ollama: GOOD });
    const userId = "fallback-user";
    await prisma.settings.create({
      data: { userId, provider: "openrouter", apiKeys: "sk-or-v1-expired-zzzz", reasoningModel: "nvidia/x:free", codingModel: "nvidia/x:free" },
    });
    const p = await prisma.project.create({
      data: { name: "t", userId, mode: "chat", messages: { create: { role: "USER", type: "RESULT", content: "hello" } } },
    });

    await runProjectTask({ projectId: p.id, value: "hello", providerOverride: { provider: "ollama", model: "pixe-qwen3:4b" } });

    // Not one request to OpenRouter - not even the key check.
    expect(calls.filter((c) => c.url.includes("openrouter.ai"))).toEqual([]);
    // The answer came from the chosen local model.
    const completion = calls.find((c) => c.url.endsWith("/chat/completions"));
    expect(completion?.url.startsWith("http://localhost:11434")).toBe(true);
    expect((completion?.body as { model: string }).model).toBe("pixe-qwen3:4b");
    const reply = await prisma.message.findFirst({ where: { projectId: p.id, role: "ASSISTANT" }, orderBy: { createdAt: "desc" } });
    expect(reply).toMatchObject({ type: "RESULT", content: "local answer from pixe-qwen3:4b" });

    // For this message only: Settings still point at the cloud provider.
    const after = await prisma.settings.findUnique({ where: { userId } });
    expect(after).toMatchObject({ provider: "openrouter", apiKeys: "sk-or-v1-expired-zzzz", reasoningModel: "nvidia/x:free" });

    // And the activity feed says what happened.
    const said = await prisma.activityEvent.findFirst({ where: { projectId: p.id, label: { contains: "(local)" } } });
    expect(said?.detail).toMatch(/Settings are unchanged/);
  }, 120_000);
});
