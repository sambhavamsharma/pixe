import { describe, expect, it } from "vitest";
import { modelFields, modelIds, primaryModel } from "./model";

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
