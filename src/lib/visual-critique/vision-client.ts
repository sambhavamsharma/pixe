import { isVisionCapableModel, primaryModel } from "@/lib/model";
import type { ResolvedProviderConfig } from "@/lib/providers";
import type { ClicheFlag } from "@/lib/taste/types";

/**
 * Talks to a vision-capable model with a raw fetch, bypassing agent-kit
 * entirely - there is no multimodal plumbing anywhere else in this codebase
 * to build on, so this mirrors the existing precedent for "talk to the
 * provider directly" already used by probeProvider() in
 * src/modules/settings/server/procedures.ts.
 *
 * Every failure mode (no vision model configured, network error, bad JSON,
 * timeout) returns null rather than throwing - the Visual Critique Loop
 * treats null as "skip this round," never as a reason to fail the build.
 */

export interface CritiqueIssue {
  description: string;
  fix: string;
  severity: "low" | "medium" | "high";
}

export interface CritiqueResult {
  verdict: "ship" | "needs-work";
  issues: CritiqueIssue[];
}

/*
 * Measured, not guessed. With a short brief this model answered in 3-13s and
 * never failed; with the real 3,140-character Design Brief it failed 3 times
 * out of 3, and one of those took exactly 45,030ms - the old 45s deadline
 * firing. A reasoning vision model reviewing a screenshot against a 3k brief
 * legitimately takes over a minute, so the deadline, not the model, was the
 * problem.
 */
const TIMEOUT_MS = Number(process.env.VISION_TIMEOUT_MS ?? 120_000);

/*
 * Room for the reasoning AND the JSON. This model emits a long private
 * reasoning trace before its answer: completion usage reached 740 tokens on a
 * SHORT brief, so 1024 left nothing for the answer once the brief grew and
 * the trace grew with it.
 */
const MAX_TOKENS = Number(process.env.VISION_MAX_TOKENS ?? 3072);

/** One retry. A fast null is usually a free-tier rate limit, which passes. */
const ATTEMPTS = 2;
const RETRY_DELAY_MS = 3_000;

/** Which model id to point the critique at - an explicit override, else auto-detect. */
export function resolveVisionModel(config: ResolvedProviderConfig): string | null {
  // Settings may hold a fallback list; a screenshot review goes to one model.
  for (const setting of [config.visionModel, config.codingModel, config.reasoningModel]) {
    const id = setting ? primaryModel(setting) : "";
    if (id && isVisionCapableModel(id)) return id;
  }
  return null;
}

const SYSTEM_PROMPT = `You are a design critic reviewing a screenshot of a generated website against its design brief. Respond with ONLY a JSON object, no markdown fences, no commentary:

{
  "verdict": "ship" | "needs-work",
  "issues": [
    { "description": "what's wrong, specifically", "fix": "a concrete, spatial instruction - name the region (left third, cols 6-12, above the fold) and the exact change", "severity": "low" | "medium" | "high" }
  ]
}

Rules:
- "ship" with an empty issues array if the page genuinely looks intentionally designed and matches its brief.
- Never say vague things like "make it more beautiful" or "improve the hero" - name the exact element, its current position/size, and what it should become instead.
- List at most 5 issues, most severe first.
- Judge against the brief you were given, not generic taste - a Brutalist site with hard shadows is correct, not a bug.`;

function buildUserText(designBrief: string, clicheFlags: ClicheFlag[]): string {
  const flagLines = clicheFlags.map((f) => `- [${f.severity}] ${f.description}`).join("\n");
  return [
    "Design brief this site should match:",
    designBrief,
    clicheFlags.length ? `\nAutomated code review already flagged:\n${flagLines}` : "",
    "\nReview the attached screenshot against the brief.",
  ]
    .filter(Boolean)
    .join("\n");
}

function extractJson(text: string): unknown {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

/** Exported for tests - the verdict-derivation rules below are easy to get wrong. */
export function parseCritique(raw: unknown): CritiqueResult | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const issues = Array.isArray(obj.issues)
    ? obj.issues
        .filter((i): i is Record<string, unknown> => Boolean(i) && typeof i === "object")
        .map((i) => ({
          description: String(i.description ?? ""),
          fix: String(i.fix ?? ""),
          severity: (i.severity === "high" || i.severity === "medium" || i.severity === "low"
            ? i.severity
            : "medium") as CritiqueIssue["severity"],
        }))
        .filter((i) => i.description && i.fix)
    : [];

  /*
   * Derive the verdict when the model does not give a usable one.
   *
   * Requiring the exact string threw away otherwise good critiques: a 7B
   * local vision model asked for {"verdict":...} answered {"verdict":"cat"}
   * on the very first try, which returned null here and skipped the round.
   * The issue list is the part the refinement step actually consumes, and it
   * says the same thing - issues means needs-work, none means ship - so an
   * unusable verdict alongside parseable issues is no longer a total loss.
   *
   * Still null when neither is usable: no verdict AND no issues is an empty
   * object, not an endorsement, and must not read as "ship".
   */
  const stated =
    obj.verdict === "ship" || obj.verdict === "needs-work" ? obj.verdict : null;
  if (!stated && issues.length === 0) return null;
  const verdict = stated ?? (issues.length > 0 ? "needs-work" : "ship");

  return { verdict, issues };
}

/** The provider's own message for a failure, which is the useful part. */
async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string } };
    return body.error?.message ?? body.error?.code ?? res.statusText ?? "no detail";
  } catch {
    return res.statusText || "no detail";
  }
}

interface TransportResult {
  text: string | null;
  /** Why there is no text, for an honest line in the activity log. */
  error?: string;
}

async function callAnthropicVision(args: {
  baseUrl: string;
  apiKey: string;
  model: string;
  imageBase64: string;
  userText: string;
  signal: AbortSignal;
}): Promise<TransportResult> {
  const url = new URL("messages", args.baseUrl.endsWith("/") ? args.baseUrl : args.baseUrl + "/").href;
  const res = await fetch(url, {
    method: "POST",
    signal: args.signal,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": args.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: args.model,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: args.imageBase64 } },
            { type: "text", text: args.userText },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    return { text: null, error: `HTTP ${res.status}: ${await errorMessage(res)}` };
  }
  const json = (await res.json()) as { content?: { type: string; text?: string }[] };
  const text = json.content?.find((c) => c.type === "text")?.text ?? null;
  return { text, error: text ? undefined : "the model returned no text" };
}

async function callOpenAiCompatibleVision(args: {
  baseUrl: string;
  apiKey: string;
  model: string;
  imageBase64: string;
  userText: string;
  signal: AbortSignal;
}): Promise<TransportResult> {
  const base = args.baseUrl.endsWith("/") ? args.baseUrl : args.baseUrl + "/";
  const url = new URL("chat/completions", base).href;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (args.apiKey) headers.Authorization = `Bearer ${args.apiKey}`;

  const res = await fetch(url, {
    method: "POST",
    signal: args.signal,
    headers,
    body: JSON.stringify({
      model: args.model,
      max_tokens: MAX_TOKENS,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: args.userText },
            { type: "image_url", image_url: { url: `data:image/png;base64,${args.imageBase64}` } },
          ],
        },
      ],
      stream: false,
    }),
  });
  if (!res.ok) {
    return { text: null, error: `HTTP ${res.status}: ${await errorMessage(res)}` };
  }

  const json = (await res.json()) as {
    choices?: {
      finish_reason?: string;
      message?: { content?: string; reasoning?: string };
    }[];
  };
  const choice = json.choices?.[0];
  const content = choice?.message?.content ?? "";
  if (content) return { text: content, error: undefined };

  /*
   * A reasoning model can spend its whole budget thinking and emit empty
   * content. The JSON is often sitting in the reasoning trace, so it is worth
   * one look before giving up - extractJson below finds an object anywhere in
   * the string.
   */
  const reasoning = choice?.message?.reasoning ?? "";
  if (reasoning.includes("{")) {
    return { text: reasoning, error: undefined };
  }

  return {
    text: null,
    error:
      choice?.finish_reason === "length"
        ? "the model ran out of tokens before answering"
        : "the model returned no content",
  };
}

export interface CritiqueAttempt {
  /** The review, or null when none could be obtained. */
  critique: CritiqueResult | null;
  /**
   * Why there is no review. Previously every cause - a timeout, a rate limit,
   * unparseable JSON, an empty answer - collapsed into the same bare null,
   * and the loop could only log "Visual review call failed".
   */
  error?: string;
}

export async function critiqueScreenshot(args: {
  imageBase64: string;
  designBrief: string;
  clicheFlags: ClicheFlag[];
  config: ResolvedProviderConfig;
  visionModel: string;
}): Promise<CritiqueAttempt> {
  const userText = buildUserText(args.designBrief, args.clicheFlags);
  const call =
    args.config.provider === "anthropic" ? callAnthropicVision : callOpenAiCompatibleVision;

  let lastError = "no attempt was made";

  /*
   * Retried once. Measured against the real brief, failures were a mix of a
   * 45s deadline, a fast free-tier rejection and one unparseable answer - the
   * fast ones pass on their own, and a second attempt is far cheaper than
   * losing the round.
   */
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const { text, error } = await call({
        baseUrl: args.config.baseUrl,
        apiKey: args.config.apiKey,
        model: args.visionModel,
        imageBase64: args.imageBase64,
        userText,
        signal: controller.signal,
      });

      if (text) {
        const critique = parseCritique(extractJson(text));
        if (critique) return { critique };
        lastError = "the model's answer was not usable JSON";
      } else {
        lastError = error ?? "the model returned nothing";
      }
    } catch (e) {
      lastError =
        (e as Error)?.name === "AbortError"
          ? `the review timed out after ${Math.round(TIMEOUT_MS / 1000)}s`
          : `the request failed: ${(e as Error)?.message ?? "unknown"}`;
    } finally {
      clearTimeout(timer);
    }

    if (attempt < ATTEMPTS) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }

  return { critique: null, error: lastError };
}
