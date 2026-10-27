import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearCapabilityCache, resolveVisionModelDetailed } from "./model-capabilities";
import { resolveProviderConfig } from "./providers";

/**
 * The catalogue is mocked so the suite stays offline and deterministic. The
 * live behaviour was verified separately against OpenRouter's real /models
 * endpoint: 308 image-capable models, of which the old name-regex accepted
 * none - which is why this module exists.
 */
const CATALOGUE = {
  data: [
    { id: "vendor/text-only:free", architecture: { input_modalities: ["text"] } },
    { id: "vendor/sees-images:free", architecture: { input_modalities: ["text", "image"] } },
    { id: "vendor/also-sees:free", architecture: { input_modalities: ["image"] } },
  ],
};

const openrouter = (over: Record<string, string>) =>
  resolveProviderConfig(
    { provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", ...over },
    {},
  );

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearCapabilityCache();
  fetchMock = vi.fn(async () => new Response(JSON.stringify(CATALOGUE), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearCapabilityCache();
});

describe("resolveVisionModelDetailed", () => {
  it("accepts a model the provider says takes images, whatever its name", async () => {
    const r = await resolveVisionModelDetailed(openrouter({ codingModel: "vendor/sees-images:free" }));
    expect(r).toEqual({ model: "vendor/sees-images:free", source: "catalogue" });
  });

  it("refuses a text-only model and says what would fix it", async () => {
    const r = await resolveVisionModelDetailed(openrouter({ codingModel: "vendor/text-only:free" }));
    expect(r.model).toBeNull();
    expect(r.reason).toMatch(/Set a vision model in Settings/);
  });

  // A role may list several ids for failover; the vision-capable one is not
  // necessarily first, and only checking the first missed it.
  it("searches every id in a failover list", async () => {
    const r = await resolveVisionModelDetailed(
      openrouter({ codingModel: "vendor/text-only:free, vendor/also-sees:free" }),
    );
    expect(r.model).toBe("vendor/also-sees:free");
  });

  it("prefers an explicit setting and does not call the provider at all", async () => {
    const r = await resolveVisionModelDetailed(
      openrouter({ visionModel: "vendor/whatever-the-user-picked" }),
    );
    expect(r).toEqual({ model: "vendor/whatever-the-user-picked", source: "explicit" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caches the catalogue instead of fetching per build", async () => {
    const cfg = openrouter({ codingModel: "vendor/sees-images:free" });
    await resolveVisionModelDetailed(cfg);
    await resolveVisionModelDetailed(cfg);
    await resolveVisionModelDetailed(cfg);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  /*
   * An unreachable catalogue must not be the reason a build skips its design
   * review - it falls through to the name regex instead.
   */
  it("falls back to the regex when the catalogue cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const r = await resolveVisionModelDetailed(openrouter({ codingModel: "qwen2.5-vl-72b" }));
    expect(r).toEqual({ model: "qwen2.5-vl-72b", source: "regex" });
  });

  it("uses the regex for a provider with no catalogue to ask", async () => {
    const r = await resolveVisionModelDetailed(
      resolveProviderConfig({ provider: "ollama", codingModel: "qwen2.5vl:7b" }, {}),
    );
    expect(r).toEqual({ model: "qwen2.5vl:7b", source: "regex" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports no model rather than guessing when nothing qualifies", async () => {
    const r = await resolveVisionModelDetailed(
      resolveProviderConfig({ provider: "ollama", codingModel: "llama3.1:8b", reasoningModel: "llama3.1:8b" }, {}),
    );
    expect(r.model).toBeNull();
    expect(r.source).toBe("none");
  });
});
