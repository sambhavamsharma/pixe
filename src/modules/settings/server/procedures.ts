import { z } from "zod";

import { prisma } from "@/lib/db";
import { PROVIDERS, resolveProviderConfig } from "@/lib/providers";
import { parseKeys, poolStatus } from "@/lib/key-pool";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

const settingsInput = z.object({
  provider: z.enum(PROVIDERS),
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(4000).optional(),
  reasoningModel: z.string().max(200).optional(),
  codingModel: z.string().max(200).optional(),
  utilityModel: z.string().max(200).optional(),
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
}): Promise<{ ok: boolean; summary: string; detail?: string; toolCalling?: boolean }> {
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

  const explain = (status: number, text: string) => {
    if (status === 404) {
      return `Not found (404) at ${url}. Check the endpoint — if it already ends in /v1, try it without.`;
    }
    if (status === 401 || status === 403) return `Rejected the API key (${status}).`;
    if (status === 402) return "Out of credit (402).";
    if (status === 429) return "Rate limited (429).";
    return `Returned ${status}.${text.trim() ? " " + text.slice(0, 200) : " Empty response."}`;
  };

  let first;
  try {
    first = await call({
      model: config.model,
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
    };
  }

  if (!first.ok) {
    return { ok: false, summary: "Connected, but the request was refused.", detail: explain(first.status, first.text) };
  }

  try {
    JSON.parse(first.text);
  } catch {
    return { ok: false, summary: "That endpoint did not return JSON.", detail: "It may not be OpenAI-compatible." };
  }

  // Reachable and authorised. Now: can it drive the build modes?
  let toolCalling = false;
  let toolDetail = "";
  try {
    const second = await call({
      model: config.model,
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
      max_tokens: 256,
      stream: false,
    });

    if (second.ok) {
      const parsed = JSON.parse(second.text) as {
        choices?: { message?: { tool_calls?: unknown[] } }[];
      };
      toolCalling = Boolean(parsed.choices?.[0]?.message?.tool_calls?.length);
      if (!toolCalling) toolDetail = "It answered, but returned no tool call.";
    } else {
      toolDetail = explain(second.status, second.text);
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
  };
}

export const settingsRouter = createTRPCRouter({
  get: protectedProcedure.query(async ({ ctx }) => {
    const settings = await prisma.settings.findUnique({
      where: { userId: ctx.auth.userId },
    });

    const resolved = resolveProviderConfig(settings, process.env);

    return {
      provider: resolved.provider,
      baseUrl: settings?.baseUrl ?? "",
      reasoningModel: settings?.reasoningModel ?? "",
      codingModel: settings?.codingModel ?? "",
      utilityModel: settings?.utilityModel ?? "",
      // Never send stored keys back to the client — only how many there are
      // and which are currently resting after a rejection.
      hasApiKey: resolved.apiKeys.length > 0,
      keyPool: poolStatus(resolved.apiKeys),
      // What the pipeline would actually use right now.
      resolved: {
        reasoningModel: resolved.reasoningModel,
        codingModel: resolved.codingModel,
        utilityModel: resolved.utilityModel,
        baseUrl: resolved.baseUrl,
      },
    };
  }),

  test: protectedProcedure
    .input(settingsInput)
    .mutation(async ({ input, ctx }) => {
      const saved = await prisma.settings.findUnique({
        where: { userId: ctx.auth.userId },
      });

      // Test what is on screen, so it can be checked before saving. A blank key
      // field means "keep the saved keys", so fall back to those.
      const merged = resolveProviderConfig(
        {
          provider: input.provider,
          baseUrl: input.baseUrl || saved?.baseUrl,
          apiKey: input.apiKey?.trim() ? input.apiKey : saved?.apiKey,
          apiKeys: input.apiKey?.trim() ? undefined : saved?.apiKeys,
          reasoningModel: input.reasoningModel || saved?.reasoningModel,
          codingModel: input.codingModel || saved?.codingModel,
          utilityModel: input.utilityModel || saved?.utilityModel,
        },
        process.env,
      );

      if (!merged.baseUrl) {
        return { ok: false, summary: "No endpoint set.", detail: "Fill in the endpoint first." };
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
      const keys =
        input.apiKey === undefined ? undefined : parseKeys(input.apiKey);
      const apiKeys =
        keys === undefined ? undefined : keys.join("\n") || null;

      const data = {
        provider: input.provider,
        baseUrl: input.baseUrl?.trim() || null,
        reasoningModel: input.reasoningModel?.trim() || null,
        codingModel: input.codingModel?.trim() || null,
        utilityModel: input.utilityModel?.trim() || null,
        // Keep the pool authoritative and clear the legacy single-key field.
        ...(apiKeys === undefined ? {} : { apiKeys, apiKey: null }),
      };

      await prisma.settings.upsert({
        where: { userId },
        update: data,
        create: { userId, ...data },
      });

      return { success: true };
    }),
});
