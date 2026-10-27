import { catalogueModel, resolveVisionModelDetailed } from "./model-capabilities";
import { modelIds } from "./model";
import { PROVIDER_INFO, type ResolvedProviderConfig } from "./providers";

/**
 * Can the configured model do this task? Asked before the task, not after.
 *
 * The expensive failure in this codebase is a run that spends its whole turn
 * budget on a model that was never going to manage: an Ollama model that is
 * not installed, one served at a 4096-token context that truncates the tool
 * instructions away, one that prints tool calls as text, a hosted model that
 * no longer exists. Each produced forty turns of nothing and "the agent wrote
 * no files". Each is knowable in one cheap request, so it is asked first, and
 * the answer comes back as something the user can act on.
 *
 * This only ever reports. It never picks a different provider or model: what
 * the user configured is what runs, and a model that cannot do a task is an
 * error with a remedy, not a reason to send their data somewhere else.
 */

export type TaskRequirement = "chat" | "tool-calling" | "vision";

export interface CapabilityAssessment {
  ok: boolean;
  requirement: TaskRequirement;
  provider: string;
  model: string;
  /** "provider": the provider said so. "name": inferred from the id. "assumed": nothing to ask. */
  source: "provider" | "name" | "assumed";
  /** Whether a negative answer is certain enough to refuse a run on. */
  definitive: boolean;
  reason?: string;
  remedy?: string;
  contextWindow?: number;
}

/** Build prompts are ~5,000 tokens before the conversation starts (T8). */
export const MIN_AGENT_CONTEXT = 8_192;

/** Families known to print tool calls as text rather than emit them. */
const NO_TOOL_CALLS = /qwen2\.5-coder|codellama|deepseek-coder(?!-v2)|starcoder|phi-?2\b/i;

interface OllamaShow {
  capabilities?: string[];
  parameters?: string;
  model_info?: Record<string, unknown>;
  error?: string;
}

const ollamaCache = new Map<string, { at: number; value: OllamaShow | { unreachable: string } }>();
const OLLAMA_TTL_MS = 60_000;

export function clearPolicyCache(): void {
  ollamaCache.clear();
}

/** Ollama's native API root, from the OpenAI-compatible base URL Pixe stores. */
export function ollamaRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

async function ollamaShow(baseUrl: string, model: string): Promise<OllamaShow | { unreachable: string }> {
  const key = `${baseUrl}|${model}`;
  const hit = ollamaCache.get(key);
  if (hit && Date.now() - hit.at < OLLAMA_TTL_MS) return hit.value;
  let value: OllamaShow | { unreachable: string };
  try {
    const res = await fetch(`${ollamaRoot(baseUrl)}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(5_000),
    });
    value = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as OllamaShow;
    if (!res.ok && !value.error) value = { error: `HTTP ${res.status}` };
  } catch (e) {
    value = { unreachable: (e as Error).message };
  }
  // Only answers worth keeping are cached: someone who has just started Ollama
  // or installed the model should not be told the old news for a minute.
  if (!("unreachable" in value) && !value.error) ollamaCache.set(key, { at: Date.now(), value });
  return value;
}

/** num_ctx as the model is actually served - the Modelfile's, or Ollama's 4096 default. */
export function ollamaContext(show: OllamaShow): number {
  const fromParams = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(show.parameters ?? "")?.[1];
  if (fromParams) return Number(fromParams);
  return Number(process.env.OLLAMA_CONTEXT_LENGTH ?? 4096);
}

function ok(requirement: TaskRequirement, provider: string, model: string, source: CapabilityAssessment["source"], extra: Partial<CapabilityAssessment> = {}): CapabilityAssessment {
  return { ok: true, requirement, provider, model, source, definitive: false, ...extra };
}

function no(requirement: TaskRequirement, provider: string, model: string, source: CapabilityAssessment["source"], reason: string, remedy: string, extra: Partial<CapabilityAssessment> = {}): CapabilityAssessment {
  return { ok: false, requirement, provider, model, source, definitive: source === "provider", reason, remedy, ...extra };
}

/** Whether one model id can meet one requirement, asking the provider where it can. */
export async function assessModel(
  config: Pick<ResolvedProviderConfig, "provider" | "baseUrl">,
  modelId: string,
  requirement: TaskRequirement,
): Promise<CapabilityAssessment> {
  const { provider } = config;

  if (!modelId) {
    return no(requirement, provider, modelId, "provider", "No model is configured for this role.", "Choose a model in Settings.");
  }

  if (provider === "ollama") {
    const show = await ollamaShow(config.baseUrl, modelId);
    if ("unreachable" in show) {
      return no(requirement, provider, modelId, "provider", `Ollama is not reachable at ${ollamaRoot(config.baseUrl)} (${show.unreachable}).`, "Start it with `ollama serve` (start-pixe.bat does this), or point Settings at where it runs.");
    }
    if (show.error) {
      const missing = /not found/i.test(show.error);
      return no(
        requirement,
        provider,
        modelId,
        "provider",
        missing ? `The model "${modelId}" is not installed in Ollama.` : `Ollama could not describe "${modelId}": ${show.error}`,
        missing
          ? modelId.startsWith("pixe-")
            ? `Create it from the repo's Modelfile: ollama create ${modelId} -f ollama/${modelId.replace(/:/g, "-")}.Modelfile`
            : `Install it with: ollama pull ${modelId}`
          : "Check the model name in Settings.",
      );
    }
    const caps = show.capabilities;
    const context = ollamaContext(show);
    if (requirement === "vision") {
      return caps?.includes("vision")
        ? ok(requirement, provider, modelId, "provider", { contextWindow: context })
        : no(requirement, provider, modelId, caps ? "provider" : "name", `"${modelId}" does not accept images.`, "Set a vision model (e.g. qwen2.5vl:7b) in Settings, or leave visual review off.");
    }
    if (requirement === "tool-calling") {
      if (caps && !caps.includes("tools")) {
        return no(requirement, provider, modelId, "provider", `"${modelId}" cannot call tools, and the build agents work entirely through tool calls.`, "Use a tool-calling model such as qwen3 or llama3.1 (built from a Modelfile in ollama/).", { contextWindow: context });
      }
      if (!caps && NO_TOOL_CALLS.test(modelId)) {
        return no(requirement, provider, modelId, "name", `"${modelId}" prints tool calls as text instead of making them.`, "Use a tool-calling model such as qwen3 or llama3.1.", { contextWindow: context });
      }
      if (context < MIN_AGENT_CONTEXT) {
        return no(
          requirement,
          provider,
          modelId,
          "provider",
          `"${modelId}" is served with a ${context}-token context; build prompts are longer, so Ollama would silently cut off the tool instructions.`,
          `Create it from a Modelfile with "PARAMETER num_ctx ${MIN_AGENT_CONTEXT}" (see ollama/), and check with "ollama ps".`,
          { contextWindow: context },
        );
      }
    }
    return ok(requirement, provider, modelId, caps ? "provider" : "name", { contextWindow: context });
  }

  const entry = await catalogueModel(provider, config.baseUrl, modelId);
  if (entry.catalogued) {
    if (!entry.listed) {
      return no(requirement, provider, modelId, "provider", `${PROVIDER_INFO[provider as keyof typeof PROVIDER_INFO]?.label ?? provider} does not list "${modelId}" (it may have been renamed or retired).`, "Pick a current model id in Settings.");
    }
    const m = entry.model!;
    if (requirement === "vision" && !m.vision) {
      return no(requirement, provider, modelId, "provider", `"${modelId}" does not accept images.`, "Set a vision model in Settings.");
    }
    if (requirement === "tool-calling" && m.tools === false) {
      return no(requirement, provider, modelId, "provider", `"${modelId}" does not support tool calling.`, "Pick a model that lists tool support.");
    }
    return ok(requirement, provider, modelId, "provider", { contextWindow: m.contextLength });
  }

  // OpenAI, Anthropic, Foundry, custom endpoints: nothing to ask.
  if (requirement === "tool-calling" && NO_TOOL_CALLS.test(modelId)) {
    return no(requirement, provider, modelId, "name", `"${modelId}" is not known to emit tool calls.`, "Use a tool-calling model.");
  }
  return ok(requirement, provider, modelId, "assumed");
}

/**
 * The first usable model in a role's failover list.
 *
 * A role may list several ids; OpenRouter falls through them inside one
 * request, so the role works as long as one of them does. The assessment of
 * the first id is returned when none do, since that is the one to fix.
 */
export async function assessRole(
  config: ResolvedProviderConfig,
  setting: string,
  requirement: TaskRequirement,
): Promise<CapabilityAssessment> {
  const ids = config.provider === "openrouter" ? modelIds(setting) : modelIds(setting).slice(0, 1);
  let first: CapabilityAssessment | null = null;
  for (const id of ids.length ? ids : [""]) {
    const a = await assessModel(config, id, requirement);
    if (a.ok) return a;
    first ??= a;
  }
  return first!;
}

/** What a project mode needs from its models. */
export async function assessForMode(
  config: ResolvedProviderConfig,
  mode: string,
): Promise<CapabilityAssessment[]> {
  if (mode === "website" || mode === "repo") {
    return Promise.all([
      assessRole(config, config.codingModel, "tool-calling"),
      assessRole(config, config.reasoningModel, "tool-calling"),
    ]);
  }
  return [await assessRole(config, config.reasoningModel, "chat")];
}

/** A one-paragraph explanation for the user, from the failed assessments. */
export function explainAssessments(failed: CapabilityAssessment[]): string {
  const unique = new Map(failed.map((a) => [`${a.model}|${a.reason}`, a]));
  return [...unique.values()].map((a) => `${a.reason} ${a.remedy ?? ""}`.trim()).join("\n\n");
}

/**
 * Local-only mode: the run must not send anything to a hosted provider.
 *
 * Returns the reason a run must be refused, or null when it may proceed.
 * Refusing is the whole point - silently switching to a local model would
 * also be wrong, since the user picked this provider.
 */
export function localOnlyViolation(localOnly: boolean, config: Pick<ResolvedProviderConfig, "provider" | "baseUrl">): string | null {
  if (!localOnly) return null;
  const info = PROVIDER_INFO[config.provider as keyof typeof PROVIDER_INFO];
  if (info?.local) return null;
  if (config.provider === "custom" && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(config.baseUrl + "/")) {
    return null;
  }
  return (
    `Local-only mode is on, but the selected provider is ${info?.label ?? config.provider}, which runs in the cloud. ` +
    `Nothing was sent. Switch to a local provider (Ollama or Foundry Local) in Settings, or turn local-only mode off.`
  );
}

/** Whether the visual review can run, for the same reasons the loop itself uses. */
export async function assessVision(config: ResolvedProviderConfig): Promise<CapabilityAssessment> {
  const v = await resolveVisionModelDetailed(config);
  if (!v.model) {
    return no("vision", config.provider, config.visionModel || "", "assumed", v.reason ?? "No vision-capable model is configured.", "Set a vision model in Settings to enable the visual review.");
  }
  if (config.provider === "ollama") return assessModel(config, v.model, "vision");
  return ok("vision", config.provider, v.model, v.source === "catalogue" ? "provider" : "assumed");
}
