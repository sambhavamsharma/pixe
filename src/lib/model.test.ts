import { describe, expect, it } from "vitest";
import { makeModelFactory, modelFields, modelIds, primaryModel } from "./model";
import { resolveProviderConfig } from "./providers";

describe("model lists", () => {
  const chain = "nvidia/nemotron-3-super-120b-a12b:free, nvidia/nemotron-3.5-lightning:free ,qwen/qwen3.8-27b:free";

  it("splits a comma-separated setting, first choice first", () => {
    expect(modelIds(chain)).toEqual([
      "nvidia/nemotron-3-super-120b-a12b:free",
      "nvidia/nemotron-3.5-lightning:free",
      "qwen/qwen3.8-27b:free",
    ]);
    expect(primaryModel(chain)).toBe("nvidia/nemotron-3-super-120b-a12b:free");
  });

  it("turns a list into OpenRouter's fallback chain", () => {
    expect(modelFields("openrouter", chain)).toEqual({
      model: "nvidia/nemotron-3-super-120b-a12b:free",
      models: modelIds(chain),
    });
  });

  it("sends one model everywhere else, and for a single id", () => {
    expect(modelFields("ollama", "qwen3:8b, llama3.1:8b")).toEqual({ model: "qwen3:8b" });
    expect(modelFields("openrouter", "google/gemini-2.5-flash-lite")).toEqual({
      model: "google/gemini-2.5-flash-lite",
    });
  });
});

describe("function tools", () => {
  it("keeps Foundry function schemas and disables its unsupported strict mode", () => {
    const schema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
    for (const provider of ["foundry", "openai"]) {
      const model = makeModelFactory(resolveProviderConfig({ provider, apiKey: "local-test" }))();
      if (model.format !== "openai-chat") throw new Error("Expected the OpenAI-compatible adapter");
      const body: Parameters<NonNullable<typeof model.onCall>>[1] = {
        messages: [],
        tools: [{ type: "function", function: { name: "inspect_preview", strict: true, parameters: schema } }],
      };
      model.onCall?.(model, body);
      expect(body.tools).toEqual([{ type: "function", function: { name: "inspect_preview", strict: provider === "openai", parameters: schema } }]);
    }
  });
});
