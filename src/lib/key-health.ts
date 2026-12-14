import { markKeyFailed } from "./key-pool";
import type { ResolvedProviderConfig } from "./providers";

/**
 * Whether the configured provider will accept the configured key - asked of
 * the provider, cheaply, before anything depends on it.
 *
 * An expired OpenRouter key went unnoticed until a build failed with "The
 * model provider failed: API key expired", minutes and several requests into
 * it. Now the key is checked when it is saved, every few minutes while Pixe is
 * open (a banner says so on every page, src/components/key-health-banner.tsx),
 * and before each run, which refuses at once with the reason and the fix.
 *
 * Each check is one authenticated metadata request that costs nothing: no
 * completion, no tokens.
 */

export type KeyStatus = "ok" | "rejected" | "unreachable" | "no-key" | "unknown";

export interface KeyHealth {
  status: KeyStatus;
  provider: string;
  /** What the provider said, in its own words where it gave any. */
  message: string;
  /** Which of several keys were rejected, by their last four characters. */
  rejectedKeys: string[];
  totalKeys: number;
  checkedAt: string;
}

const label = (key: string) => `…${key.slice(-4)}`;

const PROVIDER_NAME: Record<string, string> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  foundry: "Foundry",
  custom: "your provider",
  ollama: "Ollama",
};

type Probe = { ok: boolean; status: number | null; message: string };

async function probe(url: string, headers: Record<string, string>, fetchImpl: typeof fetch): Promise<Probe> {
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
    let message = "";
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      try {
        const body = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        message = (typeof body.error === "string" ? body.error : body.error?.message) ?? body.message ?? "";
      } catch {
        message = text.slice(0, 200);
      }
    }
    return { ok: res.ok, status: res.status, message };
  } catch (e) {
    return { ok: false, status: null, message: (e as Error)?.message ?? "no response" };
  }
}

/** One key against one provider. */
async function probeKey(config: ResolvedProviderConfig, key: string, fetchImpl: typeof fetch): Promise<Probe> {
  const base = config.baseUrl.replace(/\/$/, "");
  switch (config.provider) {
    case "openrouter":
      // Answers for this key specifically - a plain /models call is public and proves nothing.
      return probe(`${base}/key`, { Authorization: `Bearer ${key}` }, fetchImpl);
    case "anthropic":
      return probe("https://api.anthropic.com/v1/models", { "x-api-key": key, "anthropic-version": "2023-06-01" }, fetchImpl);
    default:
      return probe(`${base}/models`, { Authorization: `Bearer ${key}` }, fetchImpl);
  }
}

const REJECTED = new Set([401, 403]);

export async function checkKeys(config: ResolvedProviderConfig, fetchImpl: typeof fetch = fetch): Promise<KeyHealth> {
  const name = PROVIDER_NAME[config.provider] ?? config.provider;
  const base = { provider: config.provider, rejectedKeys: [] as string[], totalKeys: config.apiKeys.length, checkedAt: new Date().toISOString() };

  if (config.provider === "ollama") {
    // No key to check - whether the server is there at all is the question.
    const root = config.baseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "");
    const r = await probe(`${root}/api/tags`, {}, fetchImpl);
    return r.ok
      ? { ...base, status: "ok", message: "Ollama is running." }
      : { ...base, status: "unreachable", message: `Ollama is not answering at ${root} - start it with \`ollama serve\`.` };
  }

  if (!config.apiKeys.length) {
    if (config.provider === "foundry") {
      const url = `${config.baseUrl.replace(/\/$/, "")}/models`;
      const r = await probe(url, {}, fetchImpl);
      return r.ok
        ? { ...base, status: "ok", message: "Foundry Local is running." }
        : { ...base, status: "unreachable", message: `Foundry Local is not answering at ${url}. Check the endpoint or run \`foundry server start\`.` };
    }
    // A custom endpoint on this machine may need no key at all.
    if (config.provider === "custom") return { ...base, status: "unknown", message: "No key set; the endpoint may not need one." };
    return { ...base, status: "no-key", message: `No ${name} API key is set. Add one in Settings.` };
  }

  const results = await Promise.all(config.apiKeys.map(async (key) => ({ key, r: await probeKey(config, key, fetchImpl) })));
  const rejected = results.filter(({ r }) => r.status !== null && REJECTED.has(r.status));

  /*
   * Rest the keys the provider has just refused, so the failover loop does
   * not spend a whole attempt finding out again. On a build that attempt is a
   * sandbox reset and a network turn before the 401 arrives.
   *
   * Done here rather than by returning the keys: this result is sent to the
   * browser (the Settings page and the warning banner), so it may carry a
   * key's last four characters and never the key. Only a 401/403 rests a key
   * - a 200 from a metadata endpoint does NOT clear a cooldown, because a key
   * whose daily allowance is spent still answers OpenRouter's /key with 200.
   */
  for (const { key, r } of rejected) markKeyFailed(key, String(r.status));
  const unreachable = results.filter(({ r }) => r.status === null);
  const accepted = results.filter(({ r }) => r.ok);
  // "API key expired." reads better without its own full stop inside the brackets.
  const reason = rejected[0]?.r.message?.trim().replace(/[.\s]+$/, "");
  const why = reason ? ` (${reason})` : "";

  if (accepted.length) {
    return {
      ...base,
      status: "ok",
      rejectedKeys: rejected.map(({ key }) => label(key)),
      message: rejected.length
        ? `${accepted.length} of ${results.length} ${name} keys work; ${rejected.map(({ key }) => label(key)).join(", ")} ${rejected.length === 1 ? "was" : "were"} rejected${why}.`
        : `${name} accepted the key.`,
    };
  }
  if (rejected.length) {
    return {
      ...base,
      status: "rejected",
      rejectedKeys: rejected.map(({ key }) => label(key)),
      message: `Your ${name} key was rejected${why} - fix it in Settings.`,
    };
  }
  if (unreachable.length === results.length) {
    return { ...base, status: "unreachable", message: `${name} could not be reached (${unreachable[0].r.message}). Check the connection or the endpoint in Settings.` };
  }
  return { ...base, status: "unknown", message: `${name} answered ${results[0].r.status}${results[0].r.message ? `: ${results[0].r.message}` : ""}.` };
}

/*
 * Cached per configuration, so the banner's polling and every run do not each
 * ask the provider. A save or an explicit "check again" passes force.
 */
const CACHE_MS = 5 * 60_000;
const g = globalThis as unknown as { __pixeKeyHealth?: Map<string, { at: number; health: KeyHealth }> };
g.__pixeKeyHealth ??= new Map();

const cacheKey = (c: ResolvedProviderConfig) => `${c.provider}|${c.baseUrl}|${c.apiKeys.join(",")}`;

export async function keyHealth(config: ResolvedProviderConfig, opts: { force?: boolean } = {}): Promise<KeyHealth> {
  const key = cacheKey(config);
  const hit = g.__pixeKeyHealth!.get(key);
  if (!opts.force && hit && Date.now() - hit.at < CACHE_MS) return hit.health;
  const health = await checkKeys(config);
  g.__pixeKeyHealth!.set(key, { at: Date.now(), health });
  return health;
}
