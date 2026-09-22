/**
 * Pace and retry model-provider HTTP calls.
 *
 * A website build fires ~20 inference calls back to back. Free tiers cap
 * requests per minute (OpenRouter's free models are 15/min), so an unpaced run
 * gets a 429 partway through and dies — the agent framework surfaces it as a
 * fatal error rather than retrying.
 *
 * agent-kit builds its own requests and offers no hook for a custom fetch, so
 * this wraps global fetch. It only touches requests aimed at a model endpoint;
 * everything else passes straight through untouched.
 */

const MIN_INTERVAL_MS = Number(process.env.PROVIDER_MIN_INTERVAL_MS ?? 4500);
const MAX_RETRIES = Number(process.env.PROVIDER_MAX_RETRIES ?? 4);
const MAX_BACKOFF_MS = 60_000;

/** Model endpoints we pace. Anything else is left alone. */
const PROVIDER_PATHS = ["/chat/completions", "/v1/messages", "/api/chat"];

/**
 * Local providers (Ollama, Foundry) have no rate limits, so pacing them would
 * just add dead time to every turn.
 */
const isLocal = (url: string): boolean =>
  url.includes("localhost") || url.includes("127.0.0.1") || url.includes("0.0.0.0");

const isProviderRequest = (url: string): boolean =>
  !isLocal(url) && PROVIDER_PATHS.some((p) => url.includes(p));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serialises provider calls so the spacing below is actually honoured. */
let queue: Promise<unknown> = Promise.resolve();
let lastCallAt = 0;

async function paced<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await work();
    } finally {
      lastCallAt = Date.now();
    }
  });
  // Keep the chain alive regardless of individual failures.
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run as Promise<T>;
}

/** Honour Retry-After when the provider sends one, else exponential backoff. */
function backoffMs(res: Response, attempt: number): number {
  const header = res.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, MAX_BACKOFF_MS);
    }
  }
  return Math.min(2000 * 2 ** attempt, MAX_BACKOFF_MS);
}

declare global {
  // eslint-disable-next-line no-var
  var __pixeThrottleInstalled: boolean | undefined;
}

/**
 * Install the wrapper once per process. Safe to call repeatedly; later calls do
 * nothing.
 */
export function installProviderThrottle(): void {
  if (globalThis.__pixeThrottleInstalled) return;
  globalThis.__pixeThrottleInstalled = true;

  const original = globalThis.fetch.bind(globalThis);

  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (!isProviderRequest(url)) return original(input, init);

    return paced(async () => {
      let attempt = 0;
      for (;;) {
        const res = await original(input, init);

        /*
         * Some providers answer a refusal with a status and NO body - Shakti
         * Studio returns a bare 402 when the account cannot afford the request.
         * agent-kit does not check res.ok, it just calls .json(), so an empty
         * body surfaced as "Unexpected end of JSON input" and told the user
         * nothing. Turn it into the shape the runners already read.
         */
        if (!res.ok) {
          const body = await res.clone().text();
          if (!body.trim()) {
            throw new Error(
              `The model provider returned status code: ${res.status} with an empty response.`,
            );
          }
        }

        // Only a rate limit is worth retrying here; a bad key or an empty
        // balance will not fix itself, and the key pool handles those.
        if (res.status !== 429 || attempt >= MAX_RETRIES) return res;

        const wait = backoffMs(res, attempt);
        attempt += 1;
        console.warn(
          `[throttle] 429 from provider, retrying in ${Math.round(wait / 1000)}s ` +
            `(attempt ${attempt}/${MAX_RETRIES})`
        );
        await sleep(wait);
      }
    });
  }) as typeof fetch;
}
