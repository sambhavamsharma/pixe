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

import { Agent, setGlobalDispatcher } from "undici";

import { ProviderError } from "./provider-error";
import { repairToolCallsInCompletion } from "./tool-json";
import { noteActivity } from "./run-context";
import { noteModelRequest } from "./request-quota";
import { currentProjectId, currentRunId } from "./run-context";
import { agentFor, appendTrace, describeRequest, describeResponse, endpointOf, offeredTools } from "./call-trace";
import { replayFor } from "./replay";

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

/*
 * Every model call goes through the error handling below, local or not; only
 * the PACING depends on where the provider lives.
 *
 * This used to exclude local URLs from the wrapper altogether, which threw out
 * the error handling along with the pacing. agent-kit never checks res.ok, so
 * a 401 or 429 from a provider on this machine - a LiteLLM proxy pooling
 * upstream keys, any custom endpoint on localhost - was parsed as if it were a
 * completion. The runner then found no "status code" in anything, and key
 * failover never fired. Reproduced in src/agent/key-failover.test.ts: with two
 * keys on a localhost provider, only the first was ever tried.
 */
const isProviderRequest = (url: string): boolean =>
  PROVIDER_PATHS.some((p) => url.includes(p));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Some providers refuse a request whose max_tokens costs more than the balance
 * can cover, and say exactly what it could afford. OpenRouter:
 *
 *   "You requested up to 8192 tokens, but can only afford 2352."
 *
 * That is a request we can simply make smaller, so this pulls the number out.
 */
const affordableTokens = (body: string): number | null => {
  const m = /can only afford (\d+)/i.exec(body);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The parameter a provider is complaining about, if it named one.
 *
 * Covers both shapes OpenAI uses:
 *   "Unsupported parameter: 'max_tokens' is not supported with this model."
 *   "Unsupported value: 'temperature' does not support 0.7 with this model."
 */
const refusedParameter = (body: string): string | null =>
  /unsupported (?:parameter|value): '([a-z_]+)'/i.exec(body)?.[1] ?? null;

/**
 * Drops or renames a parameter a provider has just rejected, so the same call
 * can be made again without it.
 *
 * A safety net rather than the main path - model.ts already leaves these off
 * for the endpoints known to refuse them. This catches the ones we have not
 * met yet, at the cost of one extra round trip the first time.
 */
const withoutParameter = (
  init: RequestInit | undefined,
  name: string,
): RequestInit | null => {
  if (typeof init?.body !== "string") return null;
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (!(name in parsed)) return null;

    if (name === "max_tokens") {
      // Not unsupported so much as renamed, on newer OpenAI models.
      parsed.max_completion_tokens = parsed.max_tokens;
    }
    delete parsed[name];

    return { ...init, body: JSON.stringify(parsed) };
  } catch {
    return null;
  }
};

/** Returns a copy of the init with max_tokens lowered, or null if it cannot. */
const withSmallerBudget = (
  init: RequestInit | undefined,
  maxTokens: number,
): RequestInit | null => {
  if (typeof init?.body !== "string") return null;
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (typeof parsed.max_tokens !== "number") return null;
    // Leave headroom: the quoted figure is what the balance covers exactly.
    parsed.max_tokens = Math.max(256, Math.floor(maxTokens * 0.9));
    return { ...init, body: JSON.stringify(parsed) };
  } catch {
    return null;
  }
};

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

/**
 * Tells a rate limit that will clear from one that will not.
 *
 * Providers use 429 for both "too fast, slow down" and "you have used your
 * allowance for the day". Backing off fixes the first and is pure waste on the
 * second: four attempts with exponential backoff is half a minute spent to
 * arrive at the same refusal, repeated on every remaining turn until the
 * budget is gone.
 */
const isExhaustedQuota = (body: string): boolean => {
  const t = body.toLowerCase();
  return (
    t.includes("per-day") ||
    t.includes("per day") ||
    t.includes("daily") ||
    t.includes("quota") ||
    t.includes("insufficient") ||
    t.includes("add 10 credits") ||
    t.includes("upgrade")
  );
};

/**
 * Hands agent-kit tool calls it can parse.
 *
 * agent-kit parses each call's arguments itself and throws when it cannot,
 * which ends the run - "Failed to parse JSON with backticks", one of the most
 * common recorded failures. This repairs what can be repaired (see
 * tool-json.ts) and replaces what cannot with a note the model reads next
 * turn. A response with nothing wrong is returned as the same object.
 */
async function withRepairedToolCalls(
  res: Response,
  offered: string[],
  report: { repaired: number; dropped: { tool: string; reason: string }[] },
): Promise<Response> {
  const text = await res.clone().text();
  // Only tools this request offered may be called - see repairToolCallsInCompletion.
  const fixed = repairToolCallsInCompletion(text, offered.length ? offered : undefined);
  if (!fixed) return res;
  report.repaired += fixed.report.repaired.length;
  report.dropped.push(...fixed.report.dropped);

  const { repaired, dropped } = fixed.report;
  if (repaired.length) {
    void noteActivity(
      "retry",
      `Repaired ${repaired.length === 1 ? "a malformed tool call" : `${repaired.length} malformed tool calls`}`,
      repaired.map((r) => `${r.tool}: ${r.repairs.join(", ")}`).join("; "),
    );
  }
  for (const d of dropped) {
    void noteActivity(
      "retry",
      /not available/.test(d.reason) ? `Skipped a call to ${d.tool}, which this step does not offer` : `Skipped an unreadable ${d.tool} call`,
      `${d.reason}; the model is told and carries on`,
    );
  }

  // The body is now a different length, and already decoded.
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(fixed.body, { status: res.status, statusText: res.statusText, headers });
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
  var __pixeThrottleInstalled: boolean | undefined;
}

/**
 * Install the wrapper once per process. Safe to call repeatedly; later calls do
 * nothing.
 */
export function installProviderThrottle(): void {
  if (globalThis.__pixeThrottleInstalled) return;
  globalThis.__pixeThrottleInstalled = true;

  /*
   * Node's fetch gives up on a response after 300 s without headers. A local
   * model partly on the CPU can take longer than that to answer a long
   * prompt, and every such call failed as "fetch failed" at 303 s (Pixe
   * Bench, qwen2.5-coder:7b on a 6 GB GPU) - ending runs that were working.
   * Model calls get PIXE_MODEL_TIMEOUT_MS instead (default 30 minutes);
   * cancelling a run still stops them at once.
   */
  const timeout = Number(process.env.PIXE_MODEL_TIMEOUT_MS ?? 30 * 60_000);
  setGlobalDispatcher(new Agent({ headersTimeout: timeout, bodyTimeout: timeout }));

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

    const cassette = replayFor(url);
    if (!isProviderRequest(url)) {
      // A replayed run's key and capability checks: an empty, successful answer.
      if (cassette) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return original(input, init);
    }

    /*
     * Every model call is traced (src/lib/call-trace.ts): who asked, how big
     * the prompt was, what came back and how long it took. Read here, outside
     * the retry loop, because the run context and the asking agent belong to
     * the call, not to an attempt.
     */
    const projectId = currentProjectId() ?? null;
    const runId = currentRunId();
    const agent = agentFor(projectId);
    const request = describeRequest(init?.body);
    let offered: string[] = [];
    try {
      offered = typeof init?.body === "string" ? offeredTools(JSON.parse(init.body)) : [];
    } catch {
      offered = [];
    }
    const started = Date.now();
    let attempts = 0;
    const repairs = { repaired: 0, dropped: [] as { tool: string; reason: string }[] };
    const trace = (fields: { status: number | null; ok: boolean; response?: string; error?: string | null }) => {
      const described = fields.response ? describeResponse(fields.response) : { usage: null, toolCalls: [], finishReason: null };
      appendTrace(projectId, runId, {
        kind: "model",
        agent,
        endpoint: endpointOf(url),
        ...request,
        status: fields.status,
        ok: fields.ok,
        latencyMs: Date.now() - started,
        attempts,
        ...described,
        repaired: repairs.repaired,
        dropped: repairs.dropped,
        error: fields.error ?? null,
        replayed: Boolean(cassette),
        ...(process.env.PIXE_TRACE_BODIES === "off"
          ? {}
          : { request: typeof init?.body === "string" ? init.body : undefined, response: fields.response }),
      });
    };

    const attemptAll = async () => {
      let attempt = 0;
      let shrunk = false;
      const dropped = new Set<string>();
      let currentInit = init;

      for (;;) {
        attempts += 1;
        let res: Response;
        if (cassette) {
          // A recorded answer, not a request: nothing is sent and nothing is counted.
          const next = cassette.next(currentInit?.body);
          if (!next) {
            throw new ProviderError(
              500,
              `The replayed run asked for more model calls than were recorded (${cassette.length}).`,
              "other",
            );
          }
          res = new Response(next.body, { status: next.status, headers: { "content-type": "application/json" } });
        } else {
          // Every attempt is a request against the day's allowance - see request-quota.ts.
          noteModelRequest(url, currentInit?.body);
          res = await original(input, currentInit);
        }

        /*
         * Some providers answer with NO body at all - Shakti Studio returns a
         * bare 402 when the account cannot afford the request, and an empty
         * 200 is possible too. agent-kit does not check res.ok, it just calls
         * .json(), so either one surfaced as "Unexpected end of JSON input",
         * which tells the user nothing about what actually happened.
         *
         * Checked on every status, not just failures, because the empty body
         * is the problem regardless of what precedes it. The message carries
         * "status code: NNN" because that is the shape the runners parse to
         * turn a 402 into "out of credits".
         */
        {
          const body = await res.clone().text();
          if (!body.trim()) {
            throw new ProviderError(
              res.status,
              `The model provider returned an empty response (status code: ${res.status}). ` +
                `Check the endpoint and model in Settings — the Test connection button explains what is wrong.`,
              "empty",
            );
          }
        }

        if (res.status !== 429 && !res.ok) {
          const body = await res.clone().text();

          /*
           * A budget the balance cannot cover is not a dead end - the provider
           * has just told us what it can cover. Shrink and retry once, which
           * turns an outright failure into a working (shorter) request.
           */
          // A parameter this model will not take. Retry without it.
          const refused = refusedParameter(body);
          if (refused && !dropped.has(refused)) {
            const cleaned = withoutParameter(currentInit, refused);
            if (cleaned) {
              dropped.add(refused);
              currentInit = cleaned;
              void noteActivity(
                "retry",
                `Model refused "${refused}" — retrying without it`,
              );
              continue;
            }
          }

          const affordable = affordableTokens(body);
          if (affordable && !shrunk) {
            const smaller = withSmallerBudget(currentInit, affordable);
            if (smaller) {
              shrunk = true;
              currentInit = smaller;
              void noteActivity(
                "retry",
                "Budget too high for this key — retrying smaller",
                `max_tokens lowered to about ${Math.floor(affordable * 0.9)}`,
              );
              continue;
            }
          }

          /*
           * Otherwise surface the status in the message. The runners look for
           * "status code: NNN" to decide whether the key itself is the problem,
           * and a 402 that arrives with a JSON body never reached them - so a
           * pool of six keys would fail on the first one without ever trying
           * the rest.
           */
          let detail = "";
          try {
            const parsed = JSON.parse(body) as { error?: { message?: string } };
            detail = parsed.error?.message ?? "";
          } catch {
            detail = body.slice(0, 200);
          }
          throw new ProviderError(
            res.status,
            `The model provider refused the request (status code: ${res.status}).` +
              (detail ? ` ${detail}` : ""),
          );
        }

        // Only a rate limit is worth retrying here; a bad key or an empty
        // balance will not fix itself, and the key pool handles those.
        if (res.status !== 429) return res.ok ? withRepairedToolCalls(res, offered, repairs) : res;

        const body = await res.clone().text();

        // A spent allowance does not come back in sixteen seconds. Fail now,
        // with something the user can act on, instead of backing off into the
        // same answer four times.
        if (isExhaustedQuota(body)) {
          void noteActivity(
            "retry",
            "Rate limited — allowance used up",
            "Not retrying; this will not clear on its own",
          );
          throw new ProviderError(
            429,
            `The model provider's allowance is used up (status code: 429). ` +
              `Wait for it to reset, add credit, or choose a different model in Settings.`,
            "quota",
          );
        }

        /*
         * Retries exhausted. Throwing ends the run here; returning the 429
         * instead let the agent start another turn and rate-limit again, which
         * is how a build reached turn 19 of 20 having written nothing.
         */
        if (attempt >= MAX_RETRIES) {
          throw new ProviderError(
            429,
            `The model provider is rate limiting this request (status code: 429), ` +
              `and it did not clear after ${MAX_RETRIES} retries. Try again shortly, ` +
              `raise PROVIDER_MIN_INTERVAL_MS to pace calls further apart, or use a model with a higher limit.`,
          );
        }

        const wait = backoffMs(res, attempt);
        attempt += 1;
        console.warn(
          `[throttle] 429 from provider, retrying in ${Math.round(wait / 1000)}s ` +
            `(attempt ${attempt}/${MAX_RETRIES})`
        );
        // Silent retries read as a hang. Say so in the feed the user is watching.
        void noteActivity(
          "retry",
          `Rate limited — retrying in ${Math.round(wait / 1000)}s`,
          `Attempt ${attempt} of ${MAX_RETRIES}`,
        );
        await sleep(wait);
        // currentInit carries any earlier shrink into the retry.
      }
    };

    // Pacing serialises every call through one queue, which is right for a
    // rate-limited cloud provider and only dead time for a local one - and a
    // replayed answer was never a request at all.
    try {
      const res = await (isLocal(url) || cassette ? attemptAll() : paced(attemptAll));
      trace({ status: res.status, ok: res.ok, response: await res.clone().text().catch(() => undefined) });
      return res;
    } catch (e) {
      trace({ status: (e as { status?: number })?.status ?? null, ok: false, error: (e as Error)?.message ?? String(e) });
      throw e;
    }
  }) as typeof fetch;
}
