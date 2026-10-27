import { TRPCError } from "@trpc/server";
import { z } from "zod";

import prisma from "@/lib/db";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * The saved-component gallery.
 *
 * The harvest side (src/lib/component-memory.ts) only ever adds: every build
 * that verifies contributes its components. Without a way to look at them and
 * throw one out, a single mediocre component that happened to compile is
 * offered to every later build as a good starting point, and the memory gets
 * worse as it gets bigger. This is the curation half.
 */

/** Enough to render a card without shipping every component's full source. */
const PREVIEW_CHARS = 400;

export const componentsRouter = createTRPCRouter({
  list: protectedProcedure
    .input(
      z.object({
        kind: z.string().max(40).optional(),
      }).optional(),
    )
    .query(async ({ input, ctx }) => {
      const rows = await prisma.savedComponent.findMany({
        where: {
          userId: ctx.auth.userId,
          ...(input?.kind ? { kind: input.kind } : {}),
        },
        // Pinned first, then most recently touched - the same order the
        // retrieval scorer prefers, so the gallery shows what a build would.
        orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
        take: 200,
      });

      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        summary: row.summary,
        styleKey: row.styleKey,
        pinned: row.pinned,
        usedCount: row.usedCount,
        createdAt: row.createdAt,
        deps: JSON.parse(row.deps || "[]") as string[],
        lineCount: row.source.split("\n").length,
        preview: row.source.slice(0, PREVIEW_CHARS),
      }));
    }),

  /** The full source of one component, fetched only when actually opened. */
  source: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const row = await prisma.savedComponent.findFirst({
        where: { id: input.id, userId: ctx.auth.userId },
        select: { source: true, name: true },
      });
      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Component not found" });
      }
      return row;
    }),

  setPinned: protectedProcedure
    .input(z.object({ id: z.string().min(1), pinned: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      // Scoped by userId in the same statement rather than checked first, so
      // there is no window between the check and the write.
      const { count } = await prisma.savedComponent.updateMany({
        where: { id: input.id, userId: ctx.auth.userId },
        data: { pinned: input.pinned },
      });
      if (!count) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Component not found" });
      }
      return { ok: true };
    }),

  remove: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const { count } = await prisma.savedComponent.deleteMany({
        where: { id: input.id, userId: ctx.auth.userId },
      });
      if (!count) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Component not found" });
      }
      return { ok: true };
    }),
});
