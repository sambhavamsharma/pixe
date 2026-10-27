import { z } from "zod";

import prisma from "@/lib/db";
import { keyHealth } from "@/lib/key-health";
import { resolveProviderConfig } from "@/lib/providers";
import { diskUsage, jobsOverview, previews, runtime, workers } from "@/lib/system-status";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * The /status page: provider, worker, jobs, previews, disk. Read-only, and
 * every part answers on its own, so one slow or failing check (a provider
 * that does not answer) never blanks the rest.
 */
export const statusRouter = createTRPCRouter({
  overview: protectedProcedure.input(z.object({ forceKeyCheck: z.boolean().default(false) }).default({ forceKeyCheck: false })).query(async ({ input, ctx }) => {
    const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
    const config = resolveProviderConfig(settings, process.env);
    const settle = <T,>(p: Promise<T>) => p.then((value) => ({ ok: true as const, value })).catch((e: Error) => ({ ok: false as const, error: e?.message ?? String(e) }));

    const [provider, workerRows, jobs, previewRows, disk] = await Promise.all([
      settle(keyHealth(config, { force: input.forceKeyCheck })),
      settle(workers()),
      settle(jobsOverview()),
      settle(previews()),
      settle(diskUsage()),
    ]);
    return {
      checkedAt: new Date().toISOString(),
      runtime: runtime(),
      provider: { ...provider, models: [config.reasoningModel, config.codingModel, config.utilityModel] },
      workers: workerRows,
      jobs,
      previews: previewRows,
      disk,
    };
  }),
});
