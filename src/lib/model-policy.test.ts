import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearCapabilityCache } from "./model-capabilities";
import {
  assessForMode,
  assessModel,
  assessRole,
  clearPolicyCache,
  localOnlyViolation,
  ollamaContext,
} from "./model-policy";
import { resolveProviderConfig } from "./providers";

/*
 * Every provider response is mocked so the suite runs offline. The real
 * endpoints were probed while writing this: Ollama's /api/show answers
 * {"error":"model 'x' not found"} for a missing model, and OpenRouter's
 * /models lists supported_parameters and context_length per model.
 */

const ollama = resolveProviderConfig({ provider: "ollama", codingModel: "qwen3:4b", reasoningModel: "qwen3:4b" }, {});
const openrouter = resolveProviderConfig(
  { provider: "openrouter", codingModel: "gone/model:free, vendor/tools:free", reasoningModel: "vendor/no-tools:free" },
  {},
);

let shows: Record<string, unknown>;

beforeEach(() => {
  clearPolicyCache();
  clearCapabilityCache();
  shows = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/show")) {
        const { model } = JSON.parse(String(init?.body));
        const body = shows[model];
        if (body === "down") throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
        return new Response(JSON.stringify(body ?? { error: `model '${model}' not found` }), { status: body ? 200 : 404 });
      }
      if (url.endsWith("/models")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "vendor/tools:free", supported_parameters: ["tools", "temperature"], context_length: 131072, architecture: { input_modalities: ["text"] } },
              { id: "vendor/no-tools:free", supported_parameters: ["temperature"], context_length: 8192, architecture: { input_modalities: ["text"] } },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("Ollama", () => {
  it("says a model is not installed, and how to create the repo's own one", async () => {
    const a = await assessModel(ollama, "pixe-qwen3:4b", "tool-calling");
    expect(a).toMatchObject({ ok: false, definitive: true });
    expect(a.remedy).toContain("ollama create pixe-qwen3:4b -f ollama/pixe-qwen3-4b.Modelfile");
  });

  it("says Ollama is not running rather than blaming the model", async () => {
    shows["qwen3:4b"] = "down";
    const a = await assessModel(ollama, "qwen3:4b", "tool-calling");
    expect(a.reason).toMatch(/not reachable/);
    expect(a.remedy).toMatch(/ollama serve/);
  });

  it("refuses an agent model served at the 4096 default context (the silent-truncation trap)", async () => {
    shows["qwen3:4b"] = { capabilities: ["completion", "tools", "thinking"], parameters: "temperature 0.1" };
    const a = await assessModel(ollama, "qwen3:4b", "tool-calling");
    expect(a.ok).toBe(false);
    expect(a.contextWindow).toBe(4096);
    expect(a.remedy).toMatch(/num_ctx 8192/);
  });

  it("accepts a tool-calling model with enough context", async () => {
    shows["qwen3:4b"] = { capabilities: ["completion", "tools"], parameters: "num_ctx 8192\ntemperature 0.1" };
    expect(await assessModel(ollama, "qwen3:4b", "tool-calling")).toMatchObject({ ok: true, contextWindow: 8192, source: "provider" });
  });

  it("refuses a model that cannot call tools, on Ollama's own word", async () => {
    shows["qwen2.5-coder:7b"] = { capabilities: ["completion", "insert"], parameters: "num_ctx 32768" };
    const a = await assessModel(ollama, "qwen2.5-coder:7b", "tool-calling");
    expect(a).toMatchObject({ ok: false, definitive: true });
  });

  it("reports vision as unavailable for a text-only model instead of trying it", async () => {
    shows["qwen3:4b"] = { capabilities: ["completion", "tools"], parameters: "num_ctx 8192" };
    expect((await assessModel(ollama, "qwen3:4b", "vision")).ok).toBe(false);
  });

  it("reads num_ctx from Modelfile parameters", () => {
    expect(ollamaContext({ parameters: "num_ctx 16384\nstop <x>" })).toBe(16384);
    expect(ollamaContext({ parameters: "temperature 0.1" })).toBe(4096);
  });
});

describe("OpenRouter", () => {
  it("passes a role when any id in its failover list works", async () => {
    const a = await assessRole(openrouter, openrouter.codingModel, "tool-calling");
    expect(a).toMatchObject({ ok: true, model: "vendor/tools:free" });
  });

  it("names a model the catalogue no longer lists", async () => {
    const a = await assessModel(openrouter, "gone/model:free", "tool-calling");
    expect(a.reason).toMatch(/does not list/);
  });

  it("refuses a model without tool support for the build modes", async () => {
    const results = await assessForMode(openrouter, "website");
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect(results[1].reason).toMatch(/tool calling/);
  });
});

describe("local-only mode", () => {
  it("refuses a cloud provider and allows a local one, without switching either", () => {
    expect(localOnlyViolation(true, openrouter)).toMatch(/Local-only mode is on/);
    expect(localOnlyViolation(true, ollama)).toBeNull();
    expect(localOnlyViolation(false, openrouter)).toBeNull();
  });

  it("treats a custom endpoint on localhost as local, and one elsewhere as not", () => {
    expect(localOnlyViolation(true, { provider: "custom", baseUrl: "http://localhost:8000/v1" })).toBeNull();
    expect(localOnlyViolation(true, { provider: "custom", baseUrl: "https://api.example.com/v1" })).not.toBeNull();
  });
});
