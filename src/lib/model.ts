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
const THINKING_MODELS = /(^|\/)(qwen3|deepseek-r1|gpt-oss|magistral)/i;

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

/**
 * Ceiling on any single response.
 *
 * OpenRouter rejects a request outright when max_tokens exceeds what the
 * account's remaining balance could pay for — "You requested up to 8192 tokens,
 * but can only afford 6868" — so a budget that is merely optimistic fails the
 * whole run rather than producing a shorter answer. Lower this to match a small
 * balance; it is only a cap, so agents that ask for less are unaffected.
 */
const MAX_TOKENS_CAP = Number(process.env.AGENT_MAX_TOKENS ?? 8192);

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
export const makeModelFactory = (config: ResolvedProviderConfig) => {
  return (
    modelId: string = config.codingModel,
    temperature = 0.1,
    maxTokens = 8192,
  ) => {
    const max_tokens = budgetFor(modelId, maxTokens);

    if (config.provider === "anthropic") {
      return anthropic({
        model: modelId,
        apiKey: config.apiKey || undefined,
        defaultParameters: { max_tokens, temperature },
      });
    }

    return openai({
      model: modelId,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      // max_tokens is the token-limit parameter every OpenAI-compatible backend
      // we target accepts (Ollama, OpenRouter, Foundry Local). OpenRouter in
      // particular does NOT accept OpenAI's newer max_completion_tokens, which
      // is all the SDK types expose — hence the cast.
      defaultParameters: {
        temperature,
        max_tokens,
      } as unknown as OpenAiParams,
    });
  };
};

/** Single-model convenience for pipelines that only need one (chat). */
export const makeModel = (
  config: ResolvedProviderConfig,
  maxTokens = 2048,
  temperature = 0.7,
) => makeModelFactory(config)(config.reasoningModel, temperature, maxTokens);
