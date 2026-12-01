import { keyHealth } from "@/lib/key-health";
import { sharedPoolStatus } from "@/lib/key-cooldowns";
import { assessModel, ollamaRoot, type TaskRequirement } from "@/lib/model-policy";
import { PROVIDER_INFO, resolveProviderConfig, type ResolvedProviderConfig } from "@/lib/providers";

/**
 * Whether to offer running a message on a local model, when the cloud
 * provider cannot be used at all.
 *
 * Offered, never applied: Pixe does not switch provider on its own (the same
 * rule as local-only mode, the other way round). The user presses a button
 * naming the exact model, for one message; Settings stay as they are.
 *
 * Offered only when it would actually help:
 *  - the configured provider is a cloud one;
 *  - none of its keys can be used - the provider rejects every one, there are
 *    none, or every one is resting after a rejection;
 *  - Ollama is answering and has a model that passes the same capability
 *    check a build runs first - not merely one whose name looks right.
 */

export interface LocalFallback {
  /** The cloud keys cannot be used right now. Nothing below matters otherwise. */
  keysDead: boolean;
  /** A local model is ready to take the message. */
  available: boolean;
  model?: string;
  /** Why it is not available, and what would fix it. */
  reason?: string;
  remedy?: string;
  /** Said plainly before the user decides: local models are weaker at builds. */
  caution?: string;
}

const LOCAL = new Set(["ollama", "foundry"]);

export async function localFallbackOffer(args: {
  config: ResolvedProviderConfig;
  mode: string;
  ollamaBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<LocalFallback> {
  const { config, mode } = args;
  if (LOCAL.has(config.provider)) return { keysDead: false, available: false };

  // Are the cloud keys really unusable? A rejected or missing key, or every
  // key resting after a rejection mid-run (a daily cap passes the key check).
  const health = await keyHealth(config).catch(() => null);
  const pool = await sharedPoolStatus(config.apiKeys).catch(() => null);
  const keysDead =
    health?.status === "rejected" ||
    health?.status === "no-key" ||
    (pool !== null && pool.total > 0 && pool.available === 0);
  if (!keysDead) return { keysDead: false, available: false };

  const baseUrl = args.ollamaBaseUrl ?? PROVIDER_INFO.ollama.defaultBaseUrl;
  const root = ollamaRoot(baseUrl);
  const f = args.fetchImpl ?? fetch;

  let installed: string[];
  try {
    const res = await f(`${root}/api/tags`, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as { models?: { name?: string }[] };
    installed = (body.models ?? []).map((m) => m.name ?? "").filter(Boolean);
  } catch {
    return {
      keysDead: true,
      available: false,
      reason: "Ollama is not running on this computer.",
      remedy: "Start it with `ollama serve`, then try again - or fix the key in Settings.",
    };
  }

  const requirement: TaskRequirement = mode === "chat" ? "chat" : "tool-calling";
  // The ones Pixe is tuned for first, then anything else installed.
  const preferred = PROVIDER_INFO.ollama.recommended.filter((m) => installed.includes(m));
  const candidates = [...preferred, ...installed.filter((m) => !preferred.includes(m))];

  let firstFailure: { reason: string; remedy?: string } | null = null;
  for (const model of candidates.slice(0, 6)) {
    const a = await assessModel({ provider: "ollama", baseUrl }, model, requirement).catch(() => null);
    if (a?.ok) {
      return {
        keysDead: true,
        available: true,
        model,
        caution:
          mode === "chat"
            ? undefined
            : "Local models are much weaker at building than the cloud ones: expect a simpler result, and a slower one.",
      };
    }
    if (a && !firstFailure) firstFailure = { reason: a.reason ?? `${model} cannot do this.`, remedy: a.remedy };
  }

  return {
    keysDead: true,
    available: false,
    reason: candidates.length
      ? firstFailure?.reason ?? "None of the installed local models can do this."
      : "No local model is installed.",
    remedy: candidates.length
      ? firstFailure?.remedy
      : "Install one with `ollama create pixe-qwen3:4b -f ollama/pixe-qwen3-4b.Modelfile`.",
  };
}

/** Convenience for callers holding a Settings row. */
export function offerFor(settings: Parameters<typeof resolveProviderConfig>[0], mode: string) {
  return localFallbackOffer({ config: resolveProviderConfig(settings, process.env), mode });
}
