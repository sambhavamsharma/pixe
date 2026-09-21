import { z } from "zod";

import { prisma } from "@/lib/db";
import { PROVIDERS, resolveProviderConfig } from "@/lib/providers";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

const settingsInput = z.object({
  provider: z.enum(PROVIDERS),
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(500).optional(),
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
      // Never send the stored key back to the client — only whether one is set.
      hasApiKey: Boolean(settings?.apiKey),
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

      // An omitted apiKey leaves the stored one untouched; an empty string
      // clears it.
      const apiKey =
        input.apiKey === undefined ? undefined : input.apiKey.trim() || null;

      const data = {
        provider: input.provider,
        baseUrl: input.baseUrl?.trim() || null,
        reasoningModel: input.reasoningModel?.trim() || null,
        codingModel: input.codingModel?.trim() || null,
        utilityModel: input.utilityModel?.trim() || null,
        ...(apiKey === undefined ? {} : { apiKey }),
      };

      await prisma.settings.upsert({
        where: { userId },
        update: data,
        create: { userId, ...data },
      });

      return { success: true };
    }),
});
