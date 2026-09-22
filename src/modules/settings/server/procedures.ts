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
