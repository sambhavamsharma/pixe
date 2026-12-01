import { z } from "zod";

import prisma from "@/lib/db";
import { busyProjects, liveWorker } from "@/lib/jobs";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * The dock of running jobs: a build keeps going when its page is left or
 * minimised, and this is what the small cards at the bottom right of every
 * page poll.
 *
 * A job is listed while it runs - the agents, or the full checks that carry on
 * after a result is shown - and, for a project the user minimised, once more
 * after it ends, so the card can say how it finished instead of vanishing.
 */

interface Progress {
  turn: number;
  max: number;
  startedAt: number;
}

const parseProgress = (raw: string | null): Progress | null => {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Progress>;
    return typeof p.turn === "number" && typeof p.max === "number" && typeof p.startedAt === "number"
      ? { turn: p.turn, max: p.max, startedAt: p.startedAt }
      : null;
  } catch {
    return null;
  }
};

export const jobsRouter = createTRPCRouter({
  dock: protectedProcedure
    .input(z.object({ minimized: z.array(z.string().min(1)).max(20).default([]) }))
    .query(async ({ input, ctx }) => {
      const busy = await busyProjects();
      const running = new Map([...busy].map(([id, b]) => [id, b.background]));
      const worker = await liveWorker();
      const ids = [...new Set([...running.keys(), ...input.minimized])];
      if (!ids.length) return [];

      const projects = await prisma.project.findMany({
        where: { id: { in: ids }, userId: ctx.auth.userId },
        select: {
          id: true,
          name: true,
          mode: true,
          liveProgress: true,
          messages: {
            where: { role: "ASSISTANT" },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { type: true, createdAt: true },
          },
        },
      });

      const activities = await Promise.all(
        projects.map((p) =>
          prisma.activityEvent.findFirst({
            where: { projectId: p.id },
            orderBy: { createdAt: "desc" },
            select: { label: true, detail: true },
          }),
        ),
      );

      return projects.map((p, i) => {
        const isRunning = running.has(p.id);
        const last = p.messages[0];
        const activity = activities[i];
        return {
          id: p.id,
          name: p.name,
          mode: p.mode,
          running: isRunning,
          /** Only the full checks are left; the result is already in the chat. */
          background: isRunning ? Boolean(running.get(p.id)) : false,
          stage: activity?.label ?? null,
          detail: activity?.detail ?? null,
          progress: isRunning ? parseProgress(p.liveProgress) : null,
          outcome: isRunning ? null : last ? (last.type as "RESULT" | "PARTIAL" | "ERROR" | "CANCELLED" | "QUESTION") : null,
          /** Queued or interrupted with no worker alive to run it. */
          waitingForWorker: isRunning && !worker,
          finishedAt: isRunning ? null : last?.createdAt ?? null,
        };
      });
    }),
});
