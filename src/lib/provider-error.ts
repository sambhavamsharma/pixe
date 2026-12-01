/**
 * A model provider refused or failed a request.
 *
 * Thrown by the provider throttle (provider-throttle.ts), the one place that
 * sees every model response - agent-kit itself never checks res.ok. Carries
 * the HTTP status as a field, so the runners and the key-failover loop can ask
 * for it instead of reading it out of the message.
 *
 * They used to read it out of the message, with /status code:\s*(\d+)/. That
 * made failover depend on the wording of an error string: rephrase one
 * message and every key in a pool would fail on the first without the rest
 * ever being tried, with nothing to say why. The message still contains
 * "status code: NNN" for anything outside this repo that parses logs, but
 * nothing here reads it any more except as a last resort (statusOf).
 */

export type ProviderErrorKind =
  /** 429 that clears with time. */
  | "rate-limit"
  /** 429 for an allowance that will not come back today. */
  | "quota"
  /** 401/403: the key is wrong, expired or revoked. */
  | "auth"
  /** 402: out of credit. */
  | "credit"
  /** A response with no body at all. */
  | "empty"
  | "other";

export class ProviderError extends Error {
  readonly status: number;
  readonly kind: ProviderErrorKind;

  constructor(status: number, message: string, kind: ProviderErrorKind = kindFor(status)) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.kind = kind;
  }
}

export function kindFor(status: number): ProviderErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "credit";
  if (status === 429) return "rate-limit";
  return "other";
}

/**
 * The HTTP status behind a failed run, as a string ("429"), or undefined.
 *
 * Follows `cause` chains, since a library may wrap what was thrown. The text
 * fallback covers an error raised by something other than the throttle - an
 * SDK, or an older code path - and is deliberately last: a ProviderError's
 * field always wins over whatever its message says.
 */
export function statusOf(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof ProviderError) return String(current.status);
    current = (current as { cause?: unknown }).cause;
  }
  const raw = (error as Error)?.message ?? (typeof error === "string" ? error : "");
  return /status code:\s*(\d+)/.exec(raw)?.[1];
}
