import { z } from "zod";

import { prisma } from "@/lib/db";
import { PROVIDER_INFO, PROVIDERS, resolveProviderConfig } from "@/lib/providers";
import { MAX_KEYS, parseKeys } from "@/lib/key-pool";
import { sharedPoolStatus } from "@/lib/key-cooldowns";
import { resolveVisionModelDetailed } from "@/lib/model-capabilities";
import { modelFields } from "@/lib/model";
import { assessRole, localOnlyViolation } from "@/lib/model-policy";
import { quotaStatus } from "@/lib/request-quota";
import { keyHealth } from "@/lib/key-health";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

const settingsInput = z.object({
  provider: z.enum(PROVIDERS),
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(4000).optional(),
  reasoningModel: z.string().max(200).optional(),
  codingModel: z.string().max(200).optional(),
  utilityModel: z.string().max(200).optional(),
  /** Overrides which model the Visual Critique Loop uses for a screenshot
   *  review. Blank means auto-detect from codingModel/reasoningModel. */
  visionModel: z.string().max(200).optional(),
  /** Used only to push the working branch to the user's own remote. */
  githubToken: z.string().max(500).optional(),
  vercelToken: z.string().max(500).optional(),
  /** Never send project data to a cloud provider or online service. Omitted keeps what is stored. */
  localOnly: z.boolean().optional(),
});

/**
 * A connection check that answers the question actually being asked: will Pixe
 * work with this, not merely is the URL reachable.
 *
 * So it makes two real calls - a tiny completion, then a tiny tool call - and
 * reports them separately. Build modes are driven entirely by tool calls, so an
 * endpoint that answers but cannot call a tool is only good for chat.
 */
async function probeProvider(config: {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<{
  ok: boolean;
  summary: string;
  detail?: string;
  /** What to change to make it work. */
  fix?: string;
  toolCalling?: boolean;
}> {
  // agent-kit appends this to the base url, so the probe must match or it would
  // be testing a different address than the one the agents use.
  const base = config.baseUrl.endsWith("/") ? config.baseUrl : config.baseUrl + "/";
  const url = new URL("chat/completions", base).href;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const call = async (body: unknown) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      return { status: res.status, ok: res.ok, text };
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Every failure comes back with what to do about it. A bare status code sends
   * people to the docs; the fix is usually one specific edit in this dialog.
   */
  const explain = (
    status: number,
    text: string,
  ): { detail: string; fix: string } => {
    const body = text.trim() ? text.slice(0, 200) : "";
    const says = (needle: string) => body.toLowerCase().includes(needle);

    if (status === 404) {
      return {
        detail: `Not found (404) at ${url}.`,
        fix: config.baseUrl.replace(/\/$/, "").endsWith("/v1")
          ? "The endpoint already ends in /v1, and Pixe appends /chat/completions itself. Remove the /v1."
          : "Check the endpoint. It should be the base URL only — Pixe appends /chat/completions.",
      };
    }

    if (status === 400 && (says("model") || says("deployment"))) {
      return {
        detail: `The endpoint rejected the model id (400). ${body}`,
        fix: `"${config.model}" is not a model this endpoint serves. Copy the exact id from the provider's dashboard — it is often shorter than the full path, e.g. "deepseek-r1" rather than "vendor/deepseek/r1".`,
      };
    }

    if (status === 400) {
      return { detail: `Rejected the request (400). ${body}`, fix: "Check the model id and endpoint against the provider's dashboard." };
    }

    if (status === 401 || status === 403) {
      return {
        detail: `Rejected the API key (${status}).`,
        fix: "Paste the key again from the provider's dashboard. If it expires, generate a fresh one.",
      };
    }

    if (status === 402) {
      return {
        detail: "Out of credit (402).",
        fix: "Top the account up. Some providers also refuse a request whose max_tokens costs more than the balance, so a smaller AGENT_MAX_TOKENS can buy time.",
      };
    }

    if (status === 429) {
      return {
        detail: "Rate limited (429).",
        fix: "Wait and retry, or add more keys — Pixe rests a limited key and moves to the next.",
      };
    }

    return {
      detail: `Returned ${status}.${body ? " " + body : " Empty response."}`,
      fix: "Check the endpoint and model id against the provider's dashboard.",
    };
  };

  let first;
  try {
    first = await call({
      ...modelFields(config.provider, config.model),
      messages: [{ role: "user", content: "Reply with just: OK" }],
      max_tokens: 16,
      stream: false,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      summary: "Could not reach the endpoint.",
      detail: message.includes("abort") ? "Timed out after 30s." : message,
      fix: "Check the endpoint is spelled correctly and reachable from this machine. A local server must be running.",
    };
  }

  if (!first.ok) {
    const { detail, fix } = explain(first.status, first.text);
    return { ok: false, summary: "Connected, but the request was refused.", detail, fix };
  }

  try {
    JSON.parse(first.text);
  } catch {
    return {
      ok: false,
      summary: "That endpoint did not return JSON.",
      detail: "It may not be OpenAI-compatible.",
      fix: 'Point this at the base URL of an OpenAI-compatible API — one that serves a "/chat/completions" route.',
    };
  }

  /*
   * Reachable and authorised. Now: can it drive the build modes?
   *
   * Tried more than once on purpose. Tool calling is not deterministic in
   * smaller models - qwen3:4b emits one about three times in four - so a single
   * sample would fail a model that works, and the button would send people off
   * changing settings that were already right. Any success is a pass.
   *
   * The budget is generous because a reasoning model spends part of it thinking
   * before it gets to the call.
   */
  let toolCalling = false;
  let toolDetail = "";
  let toolFix = "";
  const TOOL_ATTEMPTS = 3;

  try {
    for (let attempt = 0; attempt < TOOL_ATTEMPTS && !toolCalling; attempt++) {
      const second = await call({
        ...modelFields(config.provider, config.model),
        messages: [
          { role: "system", content: "Use the provided tool. Do not answer in text." },
          { role: "user", content: "Write a file called a.txt containing the word hello." },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "writeFile",
              description: "Write one file.",
              parameters: {
                type: "object",
                properties: { path: { type: "string" }, content: { type: "string" } },
                required: ["path", "content"],
              },
            },
          },
        ],
        max_tokens: 1024,
        stream: false,
      });

      if (!second.ok) {
        const e = explain(second.status, second.text);
        toolDetail = e.detail;
        toolFix = e.fix;
        break;
      }

      const parsed = JSON.parse(second.text) as {
        choices?: { message?: { tool_calls?: unknown[] } }[];
      };
      toolCalling = Boolean(parsed.choices?.[0]?.message?.tool_calls?.length);

      if (!toolCalling) {
        toolDetail = `It answered, but returned no tool call in ${TOOL_ATTEMPTS} tries.`;
        toolFix = "Chat will work. For the build modes pick a model that supports tool calling — most instruct models do; some reasoning-only ones do not.";
      }
    }
  } catch {
    toolDetail = "The tool-calling check could not be completed.";
  }

  return {
    ok: true,
    toolCalling,
    summary: toolCalling
      ? "Connected. Chat and the build modes should both work."
      : "Connected — chat will work.",
    detail: toolCalling
      ? undefined
      : `Build modes need tool calling. ${toolDetail}`.trim(),
    fix: toolCalling ? undefined : toolFix || undefined,
  };
}

export const settingsRouter = createTRPCRouter({
  get: protectedProcedure.query(async ({ ctx }) => {
    const settings = await prisma.settings.findUnique({
      where: { userId: ctx.auth.userId },
    });

    const resolved = resolveProviderConfig(settings, process.env);
    // Asks the provider's catalogue where it can; cached for 30 minutes, so
    // opening Settings does not cost a request each time.
    const visionResolution = await resolveVisionModelDetailed(resolved);

    return {
      provider: resolved.provider,
      baseUrl: settings?.baseUrl ?? "",
      reasoningModel: settings?.reasoningModel ?? "",
      codingModel: settings?.codingModel ?? "",
      utilityModel: settings?.utilityModel ?? "",
      visionModel: settings?.visionModel ?? "",
      // Never send stored keys back to the client — only how many there are
      // and which are currently resting after a rejection.
      hasApiKey: resolved.apiKeys.length > 0,
      // Same rule as the model keys: say whether one is set, never what it is.
      hasGithubToken: Boolean(
        settings?.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim()
      ),
      // So the dialog can explain that the environment is already providing it.
      githubTokenFromEnv:
        !settings?.githubToken?.trim() && Boolean(process.env.GITHUB_TOKEN?.trim()),
      hasVercelToken: Boolean(
        settings?.vercelToken?.trim() || process.env.VERCEL_TOKEN?.trim()
      ),
      vercelTokenFromEnv:
        !settings?.vercelToken?.trim() && Boolean(process.env.VERCEL_TOKEN?.trim()),
      // Shared, not this process's own: builds run in the worker, which is
      // where keys are actually rested.
      keyPool: await sharedPoolStatus(resolved.apiKeys),
      maxKeys: MAX_KEYS,
      // What the pipeline would actually use right now.
      resolved: {
        reasoningModel: resolved.reasoningModel,
        codingModel: resolved.codingModel,
        utilityModel: resolved.utilityModel,
        baseUrl: resolved.baseUrl,
      },
      /*
       * Whether the Visual Critique Loop will actually run, decided the same
       * way the loop decides it - by asking the provider which of its models
       * accept images, not by matching their names.
       *
       * The page already said "will be skipped"; what it could not say was
       * WHY, or what would fix it. Both now come from the same resolution the
       * loop runs, so the explanation cannot drift from the behaviour.
       */
      vision: {
        model: visionResolution.model,
        source: visionResolution.source,
        reason: visionResolution.reason ?? null,
        suggestions: PROVIDER_INFO[resolved.provider].recommendedVision ?? [],
      },
      // Kept for any caller still reading the old field.
      effectiveVisionModel: visionResolution.model,
      localOnly: Boolean(settings?.localOnly),
      /** Whether the current provider would send anything off this machine. */
      external: !PROVIDER_INFO[resolved.provider].local,
      localOnlyViolation: localOnlyViolation(Boolean(settings?.localOnly), resolved),
    };
  }),

  /**
   * Can each configured model do its job? Asked of the provider where it can
   * answer (Ollama's /api/show, OpenRouter's catalogue): installed or not,
   * tool calling, context window, image input. Read-only - nothing is changed
   * or switched based on it.
   */
  /**
   * Requests left today on a free-model allowance, and what a run of each kind
   * usually takes - for the warning before a build that cannot finish. Says
   * `tracked: false` for a provider with no daily allowance to speak of.
   */
  /** Whether the provider accepts the saved key - for the banner on every page and the Settings page. */
  keyHealth: protectedProcedure
    .input(z.object({ force: z.boolean().default(false) }).default({ force: false }))
    .query(async ({ input, ctx }) => {
      const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
      return keyHealth(resolveProviderConfig(settings, process.env), { force: input.force });
    }),

  quota: protectedProcedure.query(async ({ ctx }) => {
    const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
    const resolved = resolveProviderConfig(settings, process.env);
    return quotaStatus({
      provider: resolved.provider,
      baseUrl: resolved.baseUrl,
      apiKeys: resolved.apiKeys,
      models: [resolved.reasoningModel, resolved.codingModel, resolved.utilityModel],
    });
  }),

  capabilities: protectedProcedure.query(async ({ ctx }) => {
    const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
    const resolved = resolveProviderConfig(settings, process.env);
    // Local-only mode with a cloud provider: say so, and do not contact it.
    const violation = localOnlyViolation(Boolean(settings?.localOnly), resolved);
    if (violation) return { violation, roles: [] };
    const roles = await Promise.all([
      assessRole(resolved, resolved.codingModel, "tool-calling").then((a) => ({ role: "coding", ...a })),
      assessRole(resolved, resolved.reasoningModel, "tool-calling").then((a) => ({ role: "reasoning", ...a })),
      assessRole(resolved, resolved.utilityModel, "chat").then((a) => ({ role: "utility", ...a })),
    ]).catch(() => []);
    return { violation: null, roles };
  }),

  test: protectedProcedure
    .input(settingsInput)
    .mutation(async ({ input, ctx }) => {
      const saved = await prisma.settings.findUnique({
        where: { userId: ctx.auth.userId },
      });

      /*
       * Test what is on screen, so it can be checked before saving. A blank key
       * field means "keep the saved keys", so fall back to those.
       *
       * The endpoint only falls back while the provider is unchanged. Switching
       * the dropdown and leaving the endpoint blank used to inherit the old
       * provider's URL - so picking Ollama could quietly test the previous
       * cloud endpoint, and report its error against an Ollama model id.
       */
      const sameProvider = saved?.provider === input.provider;

      const merged = resolveProviderConfig(
        {
          provider: input.provider,
          baseUrl: input.baseUrl || (sameProvider ? saved?.baseUrl : undefined),
          apiKey: input.apiKey?.trim() ? input.apiKey : saved?.apiKey,
          apiKeys: input.apiKey?.trim() ? undefined : saved?.apiKeys,
          reasoningModel: input.reasoningModel || saved?.reasoningModel,
          codingModel: input.codingModel || saved?.codingModel,
          utilityModel: input.utilityModel || saved?.utilityModel,
          visionModel: input.visionModel || saved?.visionModel,
        },
        process.env,
      );

      if (!merged.baseUrl) {
        return {
          ok: false,
          summary: "No endpoint set.",
          detail: "This provider needs one.",
          fix: "Paste the base URL from the provider's dashboard into Endpoint.",
        };
      }

      return probeProvider({
        provider: merged.provider,
        baseUrl: merged.baseUrl,
        apiKey: merged.apiKey,
        model: merged.codingModel,
      });
    }),

  update: protectedProcedure
    .input(settingsInput)
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.auth.userId;

      // The field accepts several keys (one per line, or comma separated).
      // An omitted value keeps what is stored; an empty string clears it.
      // Capped here rather than only in the dialog, so the limit holds however
      // the mutation is called.
      const keys =
        input.apiKey === undefined
          ? undefined
          : parseKeys(input.apiKey).slice(0, MAX_KEYS);
      const apiKeys =
        keys === undefined ? undefined : keys.join("\n") || null;

      const data = {
        provider: input.provider,
        baseUrl: input.baseUrl?.trim() || null,
        reasoningModel: input.reasoningModel?.trim() || null,
        codingModel: input.codingModel?.trim() || null,
        utilityModel: input.utilityModel?.trim() || null,
        visionModel: input.visionModel?.trim() || null,
        // Keep the pool authoritative and clear the legacy single-key field.
        ...(apiKeys === undefined ? {} : { apiKeys, apiKey: null }),
        // Same contract as the keys: omitted keeps what is stored, an empty
        // string clears it. The dialog never receives the current value, so it
        // sends nothing unless the user actually typed a new one.
        ...(input.githubToken === undefined
          ? {}
          : { githubToken: input.githubToken.trim() || null }),
        ...(input.vercelToken === undefined
          ? {}
          : { vercelToken: input.vercelToken.trim() || null }),
        ...(input.localOnly === undefined ? {} : { localOnly: input.localOnly }),
      };

      const saved = await prisma.settings.upsert({
        where: { userId },
        update: data,
        create: { userId, ...data },
      });

      // Checked now, so a bad key is reported here rather than by a failed build.
      const health = await keyHealth(resolveProviderConfig(saved, process.env), { force: true }).catch(() => null);
      return { success: true, keyHealth: health };
    }),
});
