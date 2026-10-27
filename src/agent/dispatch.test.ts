import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { tempDir, useTempDatabase } from "@/test/helpers";

/*
 * The local-first guarantees, through the real entry point (runProjectTask):
 * nothing here has an OpenRouter key, and every network request is recorded.
 */

process.env.PIXE_CHECKPOINT_DIR = tempDir("dispatch-blobs");
process.env.SANDBOX_PROVIDER = "local";

let prisma: typeof import("@/lib/db").default;
let runProjectTask: typeof import("./index").runProjectTask;
let calls: string[] = [];

beforeAll(async () => {
  useTempDatabase();
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.MODEL_PROVIDER;
  prisma = (await import("@/lib/db")).default;
  ({ runProjectTask } = await import("./index"));
}, 180_000);

afterEach(() => vi.unstubAllGlobals());

function recordFetch(respond: (url: string, init?: RequestInit) => Response) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      return respond(url, init);
    }),
  );
}

async function project(userId: string, mode: string) {
  return prisma.project.create({
    data: { name: "t", userId, mode, messages: { create: { role: "USER", type: "RESULT", content: "Build a landing page" } } },
  });
}

describe("local-first dispatch", () => {
  it("refuses a cloud provider in local-only mode without contacting it, and never switches provider", async () => {
    await prisma.settings.create({ data: { userId: "local-only-user", provider: "openrouter", localOnly: true, apiKeys: "sk-or-not-real" } });
    const p = await project("local-only-user", "website");
    recordFetch(() => new Response("{}", { status: 200 }));

    const result = (await runProjectTask({ projectId: p.id, value: "Build a landing page" })) as { ok: boolean; reason: string };

    expect(result).toMatchObject({ ok: false, reason: "local-only" });
    expect(calls).toEqual([]);
    const msg = await prisma.message.findFirst({ where: { projectId: p.id, role: "ASSISTANT" } });
    expect(msg?.type).toBe("ERROR");
    expect(msg?.content).toMatch(/Local-only mode is on/);
    const run = await prisma.run.findFirst({ where: { projectId: p.id } });
    expect(run).toMatchObject({ status: "failed", kind: "website" });
  }, 120_000);

  it("with no OpenRouter credentials and no local model, a build fails fast with the command that fixes it", async () => {
    // Ollama is running and answers - but the configured model is not installed.
    recordFetch((url) =>
      url.endsWith("/api/show")
        ? new Response(JSON.stringify({ error: "model 'pixe-qwen3:4b' not found" }), { status: 404 })
        : new Response("{}", { status: 500 }),
    );
    const p = await project("ollama-user", "website");
    const started = Date.now();
    const result = (await runProjectTask({ projectId: p.id, value: "Build a landing page" })) as { reason: string };

    expect(result.reason).toBe("capability");
    expect(Date.now() - started).toBeLessThan(30_000);
    // Only the local Ollama endpoint was asked; nothing went to a cloud provider.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((u) => u.startsWith("http://localhost:11434/"))).toBe(true);
    const msg = await prisma.message.findFirst({ where: { projectId: p.id, role: "ASSISTANT" } });
    expect(msg?.content).toContain("ollama create pixe-qwen3:4b -f ollama/pixe-qwen3-4b.Modelfile");
  }, 120_000);

  it("says Ollama is not running instead of spending turns on a dead endpoint", async () => {
    recordFetch(() => {
      throw new TypeError("fetch failed: connect ECONNREFUSED 127.0.0.1:11434");
    });
    const p = await project("ollama-down-user", "chat");
    const result = (await runProjectTask({ projectId: p.id, value: "hello" })) as { reason: string };
    expect(result.reason).toBe("capability");
    const msg = await prisma.message.findFirst({ where: { projectId: p.id, role: "ASSISTANT" } });
    expect(msg?.content).toMatch(/Ollama is not reachable/);
    expect(msg?.content).toMatch(/ollama serve/);
  }, 120_000);
});
