import { describe, expect, it } from "vitest";

import { checkKeys } from "./key-health";
import type { ResolvedProviderConfig } from "./providers";

/*
 * Against a fake provider: the key check has to tell a rejected key from an
 * unreachable provider, say which of several keys failed, and quote what the
 * provider said - "API key expired" is the message that was missing the day a
 * build failed with only "The model provider failed".
 */

const config = (over: Partial<ResolvedProviderConfig>): ResolvedProviderConfig => ({
  provider: "openrouter",
  apiKeys: ["sk-or-good-1111"],
  baseUrl: "https://openrouter.ai/api/v1",
  apiKey: "sk-or-good-1111",
  reasoningModel: "m",
  codingModel: "m",
  utilityModel: "m",
  visionModel: "",
  ...over,
});

const fakeFetch = (byKey: Record<string, { status: number; body?: unknown } | "down">) =>
  (async (url: string, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>)?.Authorization ?? (init?.headers as Record<string, string>)?.["x-api-key"] ?? "";
    const key = auth.replace(/^Bearer /, "") || "none";
    const answer = byKey[key] ?? byKey[String(url)] ?? { status: 200 };
    if (answer === "down") throw new Error("connect ECONNREFUSED");
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
  }) as unknown as typeof fetch;

describe("checking a provider key", () => {
  it("reports a rejected key with the provider's own reason", async () => {
    const h = await checkKeys(config({ apiKeys: ["sk-or-old-9999"] }), fakeFetch({ "sk-or-old-9999": { status: 401, body: { error: { message: "API key expired" } } } }));
    expect(h.status).toBe("rejected");
    expect(h.message).toBe("Your OpenRouter key was rejected (API key expired) - fix it in Settings.");
    expect(h.rejectedKeys).toEqual(["…9999"]);
  });

  it("is fine while at least one key in the pool works, and names the ones that do not", async () => {
    const h = await checkKeys(
      config({ apiKeys: ["sk-or-good-1111", "sk-or-old-9999"] }),
      fakeFetch({ "sk-or-good-1111": { status: 200 }, "sk-or-old-9999": { status: 401 } }),
    );
    expect(h.status).toBe("ok");
    expect(h.rejectedKeys).toEqual(["…9999"]);
    expect(h.message).toMatch(/1 of 2 OpenRouter keys work/);
  });

  it("does not call an unreachable provider a bad key", async () => {
    const h = await checkKeys(config({}), fakeFetch({ "sk-or-good-1111": "down" }));
    expect(h.status).toBe("unreachable");
  });

  it("says when no key is set", async () => {
    expect((await checkKeys(config({ apiKeys: [] }), fakeFetch({}))).status).toBe("no-key");
  });

  it("checks that Ollama is running rather than a key", async () => {
    const down = await checkKeys(config({ provider: "ollama", apiKeys: [], baseUrl: "http://localhost:11434/v1" }), fakeFetch({ "http://localhost:11434/api/tags": "down" }));
    expect(down.status).toBe("unreachable");
    expect(down.message).toMatch(/ollama serve/);
  });

  it("checks Foundry Local without requiring an API key", async () => {
    const local = config({ provider: "foundry", apiKey: "local", apiKeys: [], baseUrl: "http://127.0.0.1:5273/v1/" });
    const url = "http://127.0.0.1:5273/v1/models";
    const fetchLocal = (async (input: string, init?: RequestInit) => {
      expect(input).toBe(url);
      expect(init?.headers).toEqual({});
      return new Response('{}');
    }) as typeof fetch;
    expect((await checkKeys(local, fetchLocal)).status).toBe("ok");
    expect((await checkKeys(local, fakeFetch({ [url]: "down" }))).status).toBe("unreachable");
  });
});
