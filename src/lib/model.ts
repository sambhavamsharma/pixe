import { anthropic, openai } from "@inngest/agent-kit";

import type { ResolvedProviderConfig } from "./providers";

/**
 * Builds the model objects the agents run on.
 *
 * All three pipelines (chat, website, repo) had their own copy of this, which
 * meant a provider quirk had to be fixed three times. There is one copy now.
 */

type OpenAiParams = NonNullable<Parameters<typeof openai>[0]["defaultParameters"]>;

/**
 * Model families that "think" before answering, spending part of the response
 * budget on reasoning tokens that never appear in the final content.
 */
const THINKING_MODELS = /(^|\/)(qwen3|deepseek-r1|gpt-oss|magistral|nemotron)/i;

/**
 * Smallest response budget a thinking model gets.
 *
 * Reasoning is charged against max_tokens, so a budget sized for the answer
 * alone is consumed before the answer starts. Measured on qwen3:8b: asked for a
 * short project title with max_tokens 1024 it produced ~1900 characters of
 * reasoning and an EMPTY content field; at 3072 it reasoned for the same length
 * and then answered "Academic Portfolio". The title and summary agents ask for
 * 1024, so without this floor every short generation in the pipeline comes back
 * blank.
 *
 * Note we deliberately do NOT disable thinking to avoid this. Ollama exposes
 * `reasoning_effort: "none"`, and it makes things worse: with thinking off,
 * qwen3 writes its reasoning into `content` instead and frequently never emits
 * the tool call at all. Measured over repeated trials on an identical
 * tool-calling prompt: thinking on called the tool 3/3, thinking off 0/3. The
 * reasoning is what gets these models to a tool call, so we pay for it.
 */
const THINKING_MIN_TOKENS = 3072;

/** Providers that accept OpenAI's reasoning_effort. */
const SUPPORTS_EFFORT = new Set(["ollama", "openrouter"]);

/**
 * Ceiling on any single response.
 *
 * OpenRouter rejects a request outright when max_tokens exceeds what the
 * account's remaining balance could pay for — "You requested up to 8192 tokens,
 * but can only afford 6868" — so a budget that is merely optimistic fails the
 * whole run rather than producing a shorter answer. Lower this to match a small
 * balance; it is only a cap, so agents that ask for less are unaffected.
 */
export const MAX_TOKENS_CAP = Number(process.env.AGENT_MAX_TOKENS ?? 8192);

/**
 * Which parameter carries the response budget.
 *
 * OpenAI's newer models reject max_tokens outright - "Unsupported parameter:
 * 'max_tokens' is not supported with this model. Use 'max_completion_tokens'
 * instead" - while OpenRouter, Ollama and Foundry only accept max_tokens. It is
 * decided by the endpoint rather than the provider id, so a Custom provider
 * pointed at api.openai.com gets it right too.
 */
const usesCompletionTokens = (baseUrl: string): boolean =>
  /api\.openai\.com/i.test(baseUrl);

/**
 * Models that accept only their default temperature.
 *
 * OpenAI's reasoning families refuse any other value outright - "Unsupported
 * value: 'temperature' does not support 0.7 with this model. Only the default
 * (1) value is supported" - so the parameter has to be left off rather than set
 * to something agreeable. Sampling is not ours to choose for these.
 */
const FIXED_TEMPERATURE = /(^|\/)(o[1-9]|gpt-5)/i;

const allowsTemperature = (baseUrl: string, modelId: string): boolean =>
  !(usesCompletionTokens(baseUrl) && FIXED_TEMPERATURE.test(modelId));

/**
 * A model setting may name several models, comma-separated, first choice first.
 *
 * Free hosted models are often overloaded or rate-limited at any given moment -
 * one run died on "Upstream error from Nvidia: Service temporarily overloaded"
 * a minute in, with two other free models answering fine. OpenRouter can fall
 * through a list natively, inside the one request, so a list there becomes its
 * `models` fallback chain. Other providers have no such thing and use the first.
 */
export const modelIds = (setting: string): string[] =>
  setting.split(",").map((id) => id.trim()).filter(Boolean);

export const primaryModel = (setting: string): string => modelIds(setting)[0] ?? setting.trim();

/** The request-body fields that select the model(s) for this provider. */
export function modelFields(provider: string, setting: string): { model: string; models?: string[] } {
  const ids = modelIds(setting);
  const model = ids[0] ?? setting.trim();
  return provider === "openrouter" && ids.length > 1 ? { model, models: ids } : { model };
}

const budgetFor = (modelId: string, maxTokens: number): number => {
  const wanted = THINKING_MODELS.test(modelId)
    ? Math.max(maxTokens, THINKING_MIN_TOKENS)
    : maxTokens;
  return Math.min(wanted, MAX_TOKENS_CAP);
};

/**
 * Returns a factory for this provider. Callers pass the model id per agent, so
 * a run can mix a cheap utility model with a stronger coding one.
 */
export const makeModelFactory = (
  config: ResolvedProviderConfig,
  opts: { thinking?: boolean } = {},
) => {
  // Thinking is what gets these models to a tool call, so it stays on unless a
  // caller says otherwise. Chat is the one that says otherwise.
  const thinking = opts.thinking ?? true;

  return (
    modelSetting: string = config.codingModel,
    temperature = 0.1,
    maxTokens = 8192,
  ) => {
    const { model: modelId, models } = modelFields(config.provider, modelSetting);
    const isThinker = THINKING_MODELS.test(modelId);
    const noThink =
      !thinking && isThinker && SUPPORTS_EFFORT.has(config.provider);
    const max_tokens = noThink ? maxTokens : budgetFor(modelId, maxTokens);

    if (config.provider === "anthropic") {
      return anthropic({
        model: modelId,
        apiKey: config.apiKey || undefined,
        defaultParameters: { max_tokens, temperature },
      });
    }

    const model = openai({
      model: modelId,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      // max_tokens is the token-limit parameter every OpenAI-compatible backend
      // we target accepts (Ollama, OpenRouter, Foundry Local). OpenRouter in
      // particular does NOT accept OpenAI's newer max_completion_tokens, which
      // is all the SDK types expose — hence the cast.
      defaultParameters: {
        ...(models ? { models } : {}),
        ...(allowsTemperature(config.baseUrl, modelId) ? { temperature } : {}),
        ...(usesCompletionTokens(config.baseUrl)
          ? { max_completion_tokens: max_tokens }
          : { max_tokens }),
        ...(noThink ? { reasoning_effort: "none" } : {}),
      } as unknown as OpenAiParams,
    });
    if (config.provider === "foundry") {
      const applyDefaults = model.onCall;
      model.onCall = (adapter, body) => {
        applyDefaults?.(adapter, body);
        // Foundry accepts function schemas but currently rejects constrained decoding.
        for (const tool of body.tools ?? []) {
          if (tool.type === "function") tool.function.strict = false;
        }
      };
    }
    return model;
  };
};

/**
 * Single-model convenience for pipelines that only need one (chat).
 *
 * Thinking is switched OFF here, and only here. The reason it is on everywhere
 * else is that it is what gets a small model to emit a tool call - but chat has
 * no tools, so the reasoning is pure latency. Measured on pixe-qwen3:4b: a
 * one-word "hello" took 2m15s with thinking on, which reads as a hung app.
 */
export const makeModel = (
  config: ResolvedProviderConfig,
  maxTokens = 2048,
  temperature = 0.7,
) =>
  makeModelFactory(config, { thinking: false })(
    config.reasoningModel,
    temperature,
    maxTokens,
  );

/**
 * Curated allowlist of model families known to accept image input. Used by
 * the Visual Critique Loop (src/agent/visual-critique-loop.ts) to decide
 * whether a screenshot review is even possible before spending a screenshot +
 * a provider call on it — most local models (qwen3, llama3.1, etc.) do not
 * support vision, and sending one an image just wastes the round.
 */
const VISION_CAPABLE_MODEL_RE =
  /gpt-4o|gpt-4\.1|gpt-5|claude-3-[5-9]|claude-sonnet-4|claude-sonnet-5|claude-opus-4|gemini-1\.5|gemini-2\.|llava|qwen2-vl|qwen2\.5-?vl/i;

export const isVisionCapableModel = (modelId: string): boolean =>
  VISION_CAPABLE_MODEL_RE.test(modelId);
