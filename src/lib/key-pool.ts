/**
 * API key pool with automatic failover.
 *
 * Free tiers cap requests per day, so a single key stops working long before
 * the work is done. Users can configure several keys; when one is rejected we
 * put it on a cooldown and move to the next.
 *
 * Cooldowns live in memory. That is deliberate: they are a short-lived hint
 * about which key is currently unhappy, not durable state worth a table. A
 * restart simply retries every key, which is the right default.
 */

const cooldowns = new Map<string, number>();

/*
 * Told about every cooldown that starts or ends, so a server-only module can
 * share them with other processes (src/lib/key-cooldowns.ts).
 *
 * A hook rather than a direct write: providers.ts imports this file and is
 * bundled into the Settings page in the browser, so it cannot reach Prisma.
 * Builds run in a separate worker process, and without sharing, the Settings
 * page - served by the web server - showed every key as available while the
 * worker was skipping the spent ones.
 */
type CooldownListener = (key: string, until: number | null, status?: string) => void;
let cooldownListener: CooldownListener | null = null;

export function setCooldownListener(listener: CooldownListener | null): void {
  cooldownListener = listener;
}

/** How long to rest a key after each kind of rejection. */
const COOLDOWN_MS: Record<string, number> = {
  // Rate limited: usually a short window, sometimes a daily cap.
  "429": 10 * 60 * 1000,
  // Out of credits: will not recover without the user topping up.
  "402": 12 * 60 * 60 * 1000,
  // Bad or revoked key: no point retrying it today.
  "401": 24 * 60 * 60 * 1000,
  "403": 24 * 60 * 60 * 1000,
};
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

/** Keys are secrets — never log them. Identify them by a short suffix. */
export const keyLabel = (key: string): string =>
  key.length <= 8 ? "…" : `…${key.slice(-4)}`;

/**
 * Split stored keys into a list. Accepts newlines or commas so users can paste
 * however they like, and drops blanks and duplicates while preserving order.
 */
export function parseKeys(raw?: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]/)) {
    const key = part.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** True when the key is not currently resting. */
export function isAvailable(key: string): boolean {
  const until = cooldowns.get(key);
  if (until === undefined) return true;
  if (Date.now() >= until) {
    cooldowns.delete(key);
    return true;
  }
  return false;
}

/** The first key that is not on cooldown, or null when all are resting. */
export function pickKey(keys: string[]): string | null {
  return keys.find(isAvailable) ?? null;
}

/** Rest a key after the provider rejected it. */
export function markKeyFailed(key: string, status?: string): void {
  const ms = (status && COOLDOWN_MS[status]) || DEFAULT_COOLDOWN_MS;
  const until = Date.now() + ms;
  cooldowns.set(key, until);
  cooldownListener?.(key, until, status);
}

/** Clear a key's cooldown, e.g. after it succeeds again. */
export function markKeyOk(key: string): void {
  cooldowns.delete(key);
  // Always, not only when this process knew of a cooldown: another process
  // may have recorded one, and a key that just worked is not resting.
  cooldownListener?.(key, null);
}

export interface PoolStatus {
  total: number;
  available: number;
  resting: { label: string; secondsLeft: number }[];
}

/** Summary for the settings UI. */
export function poolStatus(keys: string[]): PoolStatus {
  const now = Date.now();
  const resting: PoolStatus["resting"] = [];
  let available = 0;
  for (const key of keys) {
    const until = cooldowns.get(key);
    if (until !== undefined && until > now) {
      resting.push({
        label: keyLabel(key),
        secondsLeft: Math.ceil((until - now) / 1000),
      });
    } else {
      available += 1;
    }
  }
  return { total: keys.length, available, resting };
}

/**
 * Most keys one account is allowed to rotate through.
 *
 * A limit at all because each rested key is retried in turn, so a long list
 * turns one refused request into a long stall before the run gives up.
 */
export const MAX_KEYS = 7;

/** HTTP statuses that mean "this key is the problem, try another". */
export function isKeyFailure(status?: string): boolean {
  return status === "429" || status === "402" || status === "401" || status === "403";
}
