import { parseKeys, pickKey } from "./key-pool";

/**
 * Model provider registry.
 *
 * Shared by the Settings UI (client) and the agent pipeline (server), so both
 * agree on the available providers, their endpoints, and sensible defaults.
 *
 * Ollama, OpenRouter and Foundry Local all speak the OpenAI-compatible chat
 * API, so they only differ by base URL, auth, and model ids.
 */

export const PROVIDERS = ["ollama", "openrouter", "openai", "foundry", "anthropic", "custom"] as const;

export type ProviderId = (typeof PROVIDERS)[number];

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** One-line description shown in the settings dialog. */
  description: string;
  /** Runs on the user's own machine (no account, no cost). */
  local: boolean;
  /** Whether an API key is required for this provider. */
  needsApiKey: boolean;
  /** OpenAI-compatible endpoint (unused for the native Anthropic adapter). */
  defaultBaseUrl: string;
  /** Where to find/manage models, shown as a hint. */
  hint: string;
  /** Curated model ids known to support tool calling. */
  recommended: string[];
  /**
   * Model ids known to accept image input, for the Visual Critique Loop.
   *
   * Suggestions for the Settings field only - capability is decided at
   * runtime by src/lib/model-capabilities.ts, which asks the provider where
   * it can. A list here is never treated as the allowlist, which is the
   * mistake that left the whole loop dead on OpenRouter accounts.
   */
  recommendedVision?: string[];
  defaults: {
    reasoning: string;
    coding: string;
    utility: string;
  };
}

export const PROVIDER_INFO: Record<ProviderId, ProviderInfo> = {
  ollama: {
    id: "ollama",
    label: "Ollama",
    description: "Models running locally via Ollama. No account or API key.",
    local: true,
    needsApiKey: false,
    defaultBaseUrl: "http://localhost:11434/v1",
    hint: 'Build it with "ollama create pixe-qwen3:4b -f ollama/pixe-qwen3-4b.Modelfile". The Modelfile sets the context window — on the Ollama 4096 default the build prompt is silently truncated and the agent writes nothing. The model must also emit structured tool calls: the qwen3 family and llama3.1 do, qwen2.5-coder does NOT (it prints them as text).',
    recommended: ["pixe-qwen3:4b", "qwen3:8b", "llama3.1:8b"],
    recommendedVision: ["qwen2.5vl:7b", "llava:7b"],
    defaults: {
      reasoning: "pixe-qwen3:4b",
      coding: "pixe-qwen3:4b",
      utility: "pixe-qwen3:4b",
    },
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    description: "One API key for many hosted models. Usage is billed by OpenRouter.",
    local: false,
    needsApiKey: true,
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    hint: "Get a key at openrouter.ai/keys. All listed models support tool calling. You can list several model ids separated by commas - when the first is rate-limited or overloaded, OpenRouter falls through to the next in the same request.",
    recommended: [
      "google/gemini-2.5-flash-lite",
      "openai/gpt-4.1-nano",
      "deepseek/deepseek-v4-flash",
      "mistralai/mistral-small-3.2-24b-instruct",
      "anthropic/claude-sonnet-4.5",
    ],
    // Free and image-capable per OpenRouter's own /models catalogue. The
    // runtime check asks that catalogue rather than trusting this list.
    recommendedVision: [
      "nvidia/nemotron-3.5-super-vl:free",
      "google/gemma-4-31b-it:free",
      "google/gemini-2.5-flash-lite",
    ],
    defaults: {
      reasoning: "google/gemini-2.5-flash-lite",
      coding: "google/gemini-2.5-flash-lite",
      utility: "google/gemini-2.5-flash-lite",
    },
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    description: "Models from OpenAI directly. Usage is billed to your OpenAI account.",
    local: false,
    needsApiKey: true,
    defaultBaseUrl: "https://api.openai.com/v1",
    hint: "Get a key at platform.openai.com/api-keys. Newer models take max_completion_tokens rather than max_tokens; Pixe sends the right one for this endpoint automatically.",
    recommended: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "o4-mini"],
    recommendedVision: ["gpt-4.1-mini", "gpt-4o-mini"],
    defaults: {
      reasoning: "gpt-4.1-mini",
      coding: "gpt-4.1-mini",
      utility: "gpt-4.1-mini",
    },
  },
  foundry: {
    id: "foundry",
    label: "Foundry Local",
    description: "Microsoft Foundry Local — on-device models, no account or API key.",
    local: true,
    needsApiKey: false,
    defaultBaseUrl: "http://localhost:5273/v1",
    hint: 'Run "foundry server start", then "foundry model load <model>". Use the endpoint reported by "foundry server status".',
    recommended: [
      "qwen2.5-coder-7b-instruct-generic-gpu",
      "qwen2.5-0.5b-instruct-generic-gpu",
    ],
    defaults: {
      reasoning: "qwen2.5-coder-7b-instruct-generic-gpu",
      coding: "qwen2.5-coder-7b-instruct-generic-gpu",
      utility: "qwen2.5-0.5b-instruct-generic-gpu",
    },
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    description: "Claude models from Anthropic. Requires an API key.",
    local: false,
    needsApiKey: true,
    defaultBaseUrl: "https://api.anthropic.com/v1/",
    hint: "Get a key at console.anthropic.com. Highest quality, but each run is billed.",
    recommended: ["claude-sonnet-5", "claude-opus-4-8", "claude-haiku-4-5-20251001"],
    recommendedVision: ["claude-sonnet-5", "claude-haiku-4-5-20251001"],
    defaults: {
      reasoning: "claude-opus-4-8",
      coding: "claude-sonnet-5",
      utility: "claude-haiku-4-5-20251001",
    },
  },
  custom: {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    description:
      "Any other OpenAI-compatible cloud endpoint — Shakti Studio (shakticloud.ai), Groq, Together AI, Fireworks, DeepInfra, your own vLLM/LiteLLM server, and the like.",
    local: false,
    needsApiKey: true,
    defaultBaseUrl: "",
    hint: 'Fill in the endpoint and model ids from that provider\'s dashboard — e.g. Shakti Studio gives you both after you deploy a model at shakticloud.ai. Must expose an OpenAI-compatible "/chat/completions" route and support tool calling.',
    recommended: [],
    defaults: {
      reasoning: "",
      coding: "",
      utility: "",
    },
  },
};

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDERS as readonly string[]).includes(value);
}

/** Resolved, ready-to-use configuration for the agent pipeline. */
export interface ResolvedProviderConfig {
  provider: ProviderId;
  /** Every key configured for this provider, in order. */
  apiKeys: string[];
  baseUrl: string;
  apiKey: string;
  reasoningModel: string;
  codingModel: string;
  utilityModel: string;
  /** Explicit override for the Visual Critique Loop, if the user set one. Blank means auto-detect. */
  visionModel: string;
}

/**
 * Merge a stored settings row over the environment defaults. Every field is
 * optional in the DB, so anything blank falls back to env, then to the
 * provider's own defaults.
 */
export function resolveProviderConfig(
  settings?: {
    provider?: string | null;
    baseUrl?: string | null;
    apiKey?: string | null;
    apiKeys?: string | null;
    reasoningModel?: string | null;
    codingModel?: string | null;
    utilityModel?: string | null;
    visionModel?: string | null;
  } | null,
  env: Record<string, string | undefined> = {}
): ResolvedProviderConfig {
  const candidate = settings?.provider || env.MODEL_PROVIDER || "ollama";
  const provider: ProviderId = isProviderId(candidate) ? candidate : "ollama";
  const info = PROVIDER_INFO[provider];

  const pick = (...values: (string | null | undefined)[]) =>
    values.find((v) => typeof v === "string" && v.trim().length > 0)?.trim() ?? "";

  // Environment overrides describe ONE provider (the one MODEL_PROVIDER names).
  // Applying them to a different provider would send e.g. an Ollama model id
  // like "qwen3:4b" to OpenRouter, which only accepts ids like
  // "qwen/qwen-2.5-coder-32b-instruct". So env values are only consulted when
  // the selected provider matches the one the environment was configured for.
  const envProvider =
    env.MODEL_PROVIDER && isProviderId(env.MODEL_PROVIDER)
      ? env.MODEL_PROVIDER
      : "ollama";
  const useEnv = envProvider === provider;
  const fromEnv = (value: string | undefined) => (useEnv ? value : undefined);

  const apiKeyEnv: Partial<Record<ProviderId, string | undefined>> = {
    anthropic: env.ANTHROPIC_API_KEY,
    openrouter: env.OPENROUTER_API_KEY,
    openai: env.OPENAI_API_KEY,
  };

  // Prefer the configured pool; fall back to the single key, then env.
  const poolKeys = parseKeys(
    [settings?.apiKeys, settings?.apiKey].filter(Boolean).join(",")
  );
  const envKey = apiKeyEnv[provider];
  const allKeys = poolKeys.length ? poolKeys : parseKeys(envKey);
  // A key that is resting is skipped; if all are resting we still return one so
  // the caller gets a real provider error rather than a confusing empty key.
  const chosenKey = pickKey(allKeys) ?? allKeys[0] ?? "";

  return {
    provider,
    apiKeys: allKeys,
    baseUrl: pick(
      settings?.baseUrl,
      fromEnv(env.MODEL_BASE_URL ?? env.OLLAMA_BASE_URL),
      info.defaultBaseUrl
    ),
    apiKey: pick(
      chosenKey,
      // Local providers ignore the key, but the SDK requires a non-empty value.
      info.needsApiKey ? undefined : "local"
    ),
    reasoningModel: pick(
      settings?.reasoningModel,
      fromEnv(env.REASONING_MODEL),
      info.defaults.reasoning
    ),
    codingModel: pick(
      settings?.codingModel,
      fromEnv(env.CODING_MODEL),
      info.defaults.coding
    ),
    utilityModel: pick(
      settings?.utilityModel,
      fromEnv(env.UTILITY_MODEL),
      info.defaults.utility
    ),
    // No provider default here on purpose - see isVisionCapableModel in
    // src/lib/model.ts, which auto-detects from codingModel/reasoningModel
    // when this is blank.
    visionModel: pick(settings?.visionModel, fromEnv(env.VISION_MODEL)),
  };
}
