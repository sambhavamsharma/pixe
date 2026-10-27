import type { AppSpec, IntegrationSpec } from "@/lib/app-spec/schema";

/**
 * Server-side REST integrations for generated apps.
 *
 * Every call goes through one request function that the generated code cannot
 * route around: the base URL comes from an environment variable, never from
 * the request; it must be https and must not resolve to a private, loopback or
 * link-local address (the same rules as Pixe's own src/lib/net-guard.ts);
 * redirects are followed by hand and re-checked at every hop; each request has
 * a timeout and a response-size cap; only idempotent requests are retried, and
 * only a bounded number of times; credentials are read on the server, sent as
 * a header, and scrubbed from every error message.
 *
 * Each operation in the spec gets its own API route, so the browser can call
 * "get the forecast" - never "fetch this URL for me".
 */

const HTTP = `/*
 * The only way this app talks to another server. See the rules above each
 * function; they are what stop an integration becoming an open proxy.
 */
import { lookup } from "node:dns/promises";
import net from "node:net";

const TIMEOUT_MS = Number(process.env.INTEGRATION_TIMEOUT_MS ?? 10_000);
const MAX_BYTES = Number(process.env.INTEGRATION_MAX_BYTES ?? 1_000_000);
const MAX_REDIRECTS = 3;
const MAX_RETRIES = 2;

export type IntegrationErrorKind = "config" | "blocked" | "timeout" | "network" | "upstream" | "invalid-response";

export class IntegrationError extends Error {
  constructor(
    message: string,
    public kind: IntegrationErrorKind,
    public upstreamStatus?: number,
  ) {
    super(message);
    this.name = "IntegrationError";
  }
}

/*
 * Plain http and loopback addresses are refused unless this is set - for a
 * mock server in local development and tests only. Even then, link-local
 * (cloud metadata) and private network ranges stay blocked.
 */
const allowLocal = () => process.env.INTEGRATIONS_ALLOW_LOCAL === "true";

const isLoopback = (ip: string) => ip === "::1" || ip.startsWith("127.") || ip === "::ffff:127.0.0.1";

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb)/.test(v6);
}

/** Refuses anything that is not a public https URL. */
export async function assertAllowedUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IntegrationError("The integration URL is not a valid URL", "config");
  }
  if (url.protocol !== "https:" && !(allowLocal() && url.protocol === "http:")) {
    throw new IntegrationError("Only https URLs are allowed for integrations", "blocked");
  }
  if (url.username || url.password) throw new IntegrationError("Credentials must not be put in the URL", "blocked");
  const host = url.hostname.replace(/^\\[|\\]$/g, "");
  let addresses: string[];
  try {
    addresses = net.isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  } catch {
    throw new IntegrationError("The integration host could not be resolved", "network");
  }
  if (addresses.some((a) => isPrivateAddress(a) && !(allowLocal() && isLoopback(a)))) {
    throw new IntegrationError("Integrations may not call private or local addresses", "blocked");
  }
  return url;
}

/** Replaces every secret with [redacted], so no message carries one. */
export function redact(text: string, secrets: (string | undefined)[]): string {
  return secrets.reduce<string>((t, s) => (s && s.length >= 4 ? t.split(s).join("[redacted]") : t), text);
}

async function readLimited(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new IntegrationError("The upstream response is too large", "invalid-response");
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new IntegrationError("The upstream response is too large", "invalid-response");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface IntegrationRequest<T> {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  /** Values to scrub from any error - the API key, at least. */
  secrets?: (string | undefined)[];
  /** Validates the parsed JSON; throw to reject it. */
  parse?: (data: unknown) => T;
}

async function once<T>(request: IntegrationRequest<T>): Promise<T> {
  const method = request.method ?? "GET";
  let url = await assertAllowedUrl(request.url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: { Accept: "application/json", ...(method === "POST" ? { "Content-Type": "application/json" } : {}), ...request.headers },
        body: method === "POST" ? JSON.stringify(request.body ?? {}) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      if (name === "TimeoutError" || name === "AbortError") {
        throw new IntegrationError("The upstream service did not answer in " + TIMEOUT_MS + "ms", "timeout");
      }
      throw new IntegrationError("Could not reach the upstream service", "network");
    }

    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      // Re-checked at every hop: a public URL may redirect somewhere private.
      if (method !== "GET") throw new IntegrationError("The upstream service redirected a write request", "upstream", response.status);
      url = await assertAllowedUrl(new URL(location, url).toString());
      continue;
    }
    if (!response.ok) {
      throw new IntegrationError("The upstream service answered " + response.status, "upstream", response.status);
    }
    const text = await readLimited(response);
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new IntegrationError("The upstream response was not JSON", "invalid-response");
    }
    if (!request.parse) return data as T;
    try {
      return request.parse(data);
    } catch {
      throw new IntegrationError("The upstream response did not have the expected shape", "invalid-response");
    }
  }
  throw new IntegrationError("The upstream service redirected too many times", "upstream");
}

const retryable = (e: IntegrationError) =>
  e.kind === "timeout" || e.kind === "network" || (e.kind === "upstream" && (e.upstreamStatus === 429 || (e.upstreamStatus ?? 0) >= 500));

/** One integration request: validated, time-limited, size-limited, retried only when safe. */
export async function integrationRequest<T = unknown>(request: IntegrationRequest<T>): Promise<T> {
  const idempotent = (request.method ?? "GET") === "GET";
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await once(request);
    } catch (error) {
      const e =
        error instanceof IntegrationError
          ? error
          : new IntegrationError((error as Error)?.message ?? "Integration request failed", "network");
      e.message = redact(e.message, request.secrets ?? []);
      if (!idempotent || !retryable(e) || attempt >= MAX_RETRIES) throw e;
      await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
    }
  }
}

/** The HTTP response an API route sends for a failed integration call. */
export function integrationErrorStatus(error: unknown): { status: number; message: string } {
  if (!(error instanceof IntegrationError)) return { status: 500, message: "The integration failed" };
  const status = { config: 503, blocked: 502, timeout: 504, network: 502, upstream: 502, "invalid-response": 502 }[error.kind];
  return { status, message: error.message };
}
`;

const pathParams = (path: string) => [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

function client(i: IntegrationSpec): string {
  const ops = i.operations
    .map((op) => {
      const fromPath = pathParams(op.path);
      return `/** ${op.method} ${op.path}${op.description ? " - " + op.description.replace(/\*\//g, "") : ""} */
export async function ${op.name}(params: Record<string, string> = {}${op.method === "POST" ? ", body: Record<string, unknown> = {}" : ""}): Promise<unknown> {
  const { baseUrl, apiKey } = config();
  const path = ${JSON.stringify(op.path)}.replace(/\\{(\\w+)\\}/g, (_m, key: string) => encodeURIComponent(params[key] ?? ""));
  const url = new URL(baseUrl.replace(/\\/+$/, "") + path);
  for (const [key, value] of Object.entries(params)) {
    if (!${JSON.stringify(fromPath)}.includes(key)) url.searchParams.set(key, value);
  }
  return integrationRequest({
    url: url.toString(),
    method: ${JSON.stringify(op.method)},
    headers: apiKey ? { ${JSON.stringify(i.authHeader)}: ${i.authScheme ? `${JSON.stringify(i.authScheme + " ")} + apiKey` : "apiKey"} } : {},
    ${op.method === "POST" ? "body,\n    " : ""}secrets: [apiKey],
    parse: (data) => responseSchema.parse(data),
  });
}`;
    })
    .join("\n\n");

  return `import { z } from "zod";

import { IntegrationError, integrationRequest } from "./http";

/*
 * ${i.label}. The base URL${i.apiKeyEnv ? " and API key" : ""} come from the environment on the
 * server and never reach the browser.
 */
function config(): { baseUrl: string; apiKey: string | undefined } {
  const baseUrl = process.env.${i.baseUrlEnv};
  if (!baseUrl) throw new IntegrationError("${i.baseUrlEnv} is not set - see .env.example", "config");
${i.apiKeyEnv ? `  const apiKey = process.env.${i.apiKeyEnv};\n  if (!apiKey) throw new IntegrationError("${i.apiKeyEnv} is not set - see .env.example", "config");\n  return { baseUrl, apiKey };` : "  return { baseUrl, apiKey: undefined };"}
}

/** Any JSON object or array. Tighten this to the API's real shape as you learn it. */
export const responseSchema = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]);

${ops}
`;
}

function route(spec: AppSpec, i: IntegrationSpec, op: IntegrationSpec["operations"][number]): string {
  const auth = spec.auth.required;
  const handler = op.method === "GET" ? "GET" : "POST";
  return `import { NextResponse } from "next/server";

${auth ? 'import { unauthorized } from "@/lib/api";\nimport { getSessionUser } from "@/lib/auth/session";\n' : ""}import { integrationErrorStatus } from "@/lib/integrations/http";
import { ${op.name} } from "@/lib/integrations/${i.name}";

export const dynamic = "force-dynamic";

/** Only short, plain query parameters are passed on - never a URL, never a header. */
function pickParams(search: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of search) {
    if (Object.keys(out).length >= 10) break;
    if (/^[A-Za-z0-9_]{1,40}$/.test(key) && value.length <= 200) out[key] = value;
  }
  return out;
}

export async function ${handler}(request: Request) {
${auth ? "  if (!(await getSessionUser())) return unauthorized();\n" : ""}  try {
    ${op.method === "POST" ? "const body = await request.json().catch(() => ({}));\n    const data = await " + op.name + "(pickParams(new URL(request.url).searchParams), body && typeof body === \"object\" ? body : {});" : "const data = await " + op.name + "(pickParams(new URL(request.url).searchParams));"}
    return NextResponse.json({ data });
  } catch (error) {
    const { status, message } = integrationErrorStatus(error);
    return NextResponse.json({ error: message }, { status });
  }
}
`;
}

const MOCK = (spec: AppSpec) => `/*
 * A stand-in for the external APIs, for tests: answers every operation in the
 * spec with fixed JSON, never touching the real services. Start it with
 *   node tests/mock-upstream.mjs
 * and point the *_BASE_URL variables at it with INTEGRATIONS_ALLOW_LOCAL=true.
 */
import http from "node:http";

const port = Number(process.env.MOCK_PORT ?? 4010);

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/slow") {
    setTimeout(() => res.end("{}"), 60_000);
    return;
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: true, path: url.pathname, query: Object.fromEntries(url.searchParams), mock: true }));
});

server.listen(port, "127.0.0.1", () => console.log("mock upstream on http://127.0.0.1:" + port));
${spec.integrations.length ? "" : "// (This app has no integrations yet.)\n"}`;

export function integrationFiles(spec: AppSpec): Record<string, string> {
  const files: Record<string, string> = {
    "lib/integrations/http.ts": HTTP,
    "tests/mock-upstream.mjs": MOCK(spec),
  };
  for (const i of spec.integrations) {
    files[`lib/integrations/${i.name}.ts`] = client(i);
    for (const op of i.operations) {
      files[`app/api/integrations/${i.name}/${op.name}/route.ts`] = route(spec, i, op);
    }
  }
  return files;
}

/** The generated request module on its own, for testing it directly. */
export const INTEGRATION_HTTP_SOURCE = HTTP;
