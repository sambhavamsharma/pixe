import { isVisionCapableModel, modelIds } from "@/lib/model";
import type { ResolvedProviderConfig } from "@/lib/providers";

/**
 * Deciding whether a model can actually see an image.
 *
 * This used to be a single regex of known model-name patterns
 * (isVisionCapableModel in src/lib/model.ts). That is a hardcoded allowlist,
 * and it fell behind reality completely: queried against OpenRouter's live
 * catalogue it accepted 0 of the 308 image-capable models on offer, and 0 of
 * the 8 free ones. Every build on an OpenRouter account therefore skipped the
 * whole Visual Critique Loop with "no vision-capable model configured",
 * whatever the user had configured.
 *
 * So capability is asked for rather than guessed, in this order:
 *
 *   1. An explicit visionModel in Settings wins outright. The user knows
 *      their own deployment, and a name-based veto of a model they chose on
 *      purpose is exactly the failure above.
 *   2. Provider metadata, where the provider publishes it. OpenRouter's
 *      /models endpoint reports input_modalities per model, which is
 *      authoritative in a way no regex can be.
 *   3. The name regex, for providers with no catalogue to ask (Ollama,
 *      Foundry, a custom endpoint).
 *
 * Nothing here throws. A capability lookup that fails falls back to the
 * regex, because an unreachable catalogue must not be the reason a build
 * skips its design review.
 */

/** How long a fetched catalogue stays usable. Model lists change slowly. */
const CACHE_TTL_MS = 30 * 60 * 1000;

/** What a catalogue says about one model. */
export interface CatalogueModel {
  vision: boolean;
  /** Undefined when the catalogue does not say. */
  tools?: boolean;
  contextLength?: number;
}

interface CatalogueEntry {
  /** Model ids the provider says accept image input. */
  vision: Set<string>;
  /** Everything else the catalogue reported, per model id. */
  models: Map<string, CatalogueModel>;
  fetchedAt: number;
}

/** Keyed by base URL, so two providers do not share a catalogue. */
const catalogues = new Map<string, CatalogueEntry>();

/** Visible to tests, and to a settings page that wants a fresh answer. */
export function clearCapabilityCache(): void {
  catalogues.clear();
}

interface OpenRouterModel {
  id?: string;
  architecture?: { input_modalities?: string[] };
  supported_parameters?: string[];
  context_length?: number;
}

/**
 * The image-capable model ids an OpenAI-compatible catalogue advertises.
 *
 * Only OpenRouter is known to publish input_modalities; the call is harmless
 * against an endpoint that does not, since a response without the field
 * simply yields an empty set and the caller falls back to the regex.
 */
async function fetchCatalogue(baseUrl: string): Promise<Map<string, CatalogueModel>> {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetch(new URL("models", base).href, {
      signal: controller.signal,
      // The catalogue is public; sending a key here would be needless exposure.
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return new Map();

    const body = (await res.json()) as { data?: OpenRouterModel[] };
    const models = new Map<string, CatalogueModel>();
    for (const model of body.data ?? []) {
      if (!model.id) continue;
      models.set(model.id, {
        vision: Boolean(model.architecture?.input_modalities?.includes("image")),
        ...(Array.isArray(model.supported_parameters) ? { tools: model.supported_parameters.includes("tools") } : {}),
        ...(typeof model.context_length === "number" ? { contextLength: model.context_length } : {}),
      });
    }
    return models;
  } catch {
    return new Map();
  } finally {
    clearTimeout(timer);
  }
}

/** The catalogue for a base URL, fetched at most once per TTL. */
async function catalogueFor(baseUrl: string): Promise<CatalogueEntry> {
  const cached = catalogues.get(baseUrl);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }

  const models = await fetchCatalogue(baseUrl);
  const vision = new Set([...models].filter(([, m]) => m.vision).map(([id]) => id));
  // Cached even when empty, so an endpoint with no catalogue is not re-fetched
  // on every build - the regex fallback handles it either way.
  const entry = { vision, models, fetchedAt: Date.now() };
  catalogues.set(baseUrl, entry);
  return entry;
}

async function visionCatalogue(baseUrl: string): Promise<Set<string>> {
  return (await catalogueFor(baseUrl)).vision;
}

/**
 * What the provider's catalogue says about a model, or null when the provider
 * publishes none or does not list it. Shares the vision lookup's cache.
 */
export async function catalogueModel(
  provider: string,
  baseUrl: string,
  modelId: string,
): Promise<{ listed: boolean; catalogued: boolean; model?: CatalogueModel }> {
  if (!HAS_CATALOGUE.has(provider) || !baseUrl) return { listed: false, catalogued: false };
  const entry = await catalogueFor(baseUrl);
  if (!entry.models.size) return { listed: false, catalogued: false };
  const model = entry.models.get(modelId);
  return model ? { listed: true, catalogued: true, model } : { listed: false, catalogued: true };
}

/** Which providers publish per-model capability metadata worth asking for. */
const HAS_CATALOGUE = new Set(["openrouter"]);

export interface VisionResolution {
  /** The model to send a screenshot to, or null when none is usable. */
  model: string | null;
  /** Which rule decided, for an honest explanation in the UI and the logs. */
  source: "explicit" | "catalogue" | "regex" | "none";
  /** Why nothing was usable, when model is null. */
  reason?: string;
}

/**
 * Resolves the Visual Critique Loop's model, asking the provider about
 * capability where it can and explaining its decision either way.
 *
 * Async because step 2 is a network call. The loop is already async, and the
 * result is cached for 30 minutes, so this costs one request per provider per
 * half hour rather than one per build.
 */
export async function resolveVisionModelDetailed(
  config: ResolvedProviderConfig,
): Promise<VisionResolution> {
  // 1. An explicit choice is final.
  const explicit = modelIds(config.visionModel ?? "")[0];
  if (explicit) {
    return { model: explicit, source: "explicit" };
  }

  // Each role may list several ids for failover; any of them could be the
  // vision-capable one, so all are considered rather than just the first.
  const candidates = [
    ...modelIds(config.codingModel ?? ""),
    ...modelIds(config.reasoningModel ?? ""),
  ].filter(Boolean);

  // 2. Provider metadata.
  if (HAS_CATALOGUE.has(config.provider) && config.baseUrl) {
    const catalogue = await visionCatalogue(config.baseUrl);
    if (catalogue.size > 0) {
      const match = candidates.find((id) => catalogue.has(id));
      if (match) return { model: match, source: "catalogue" };

      return {
        model: null,
        source: "none",
        reason:
          `None of the configured models accept image input according to ` +
          `${config.provider}. Set a vision model in Settings to enable the ` +
          `visual design review.`,
      };
    }
  }

  // 3. Name regex, for providers with nothing to ask.
  const byName = candidates.find((id) => isVisionCapableModel(id));
  if (byName) return { model: byName, source: "regex" };

  return {
    model: null,
    source: "none",
    reason:
      `No configured model is known to accept image input. Set a vision ` +
      `model in Settings to enable the visual design review.`,
  };
}
