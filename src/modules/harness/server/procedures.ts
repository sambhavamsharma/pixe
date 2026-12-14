import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { listTraces, readTrace, summarizeTrace, type TraceEntry } from "@/lib/call-trace";
import prisma from "@/lib/db";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";
import { readTeamWorkflow } from "./workflow";

/**
 * The run trace and the lessons, for the project page's Trace tab and the
 * Settings page. Every read is scoped to the signed-in owner.
 */

async function ownedProject(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true, mode: true } });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project;
}

/** The trace without request and response bodies - those can run to megabytes and are for replay, not reading. */
function slim(e: TraceEntry) {
  if (e.kind !== "model") return e;
  const { request: _request, response: _response, ...rest } = e;
  return rest;
}

export const harnessRouter = createTRPCRouter({
  traces: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    await ownedProject(input.projectId, ctx.auth.userId);
    return listTraces(input.projectId).map(({ runId, bytes, modified }) => ({ runId, bytes, modified }));
  }),

  trace: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), runId: z.string().min(1).nullable() }))
    .query(async ({ input, ctx }) => {
      await ownedProject(input.projectId, ctx.auth.userId);
      const runId = input.runId ?? listTraces(input.projectId)[0]?.runId ?? null;
      if (!runId) return null;
      const entries = readTrace(input.projectId, runId);
      return { runId, summary: summarizeTrace(entries), entries: entries.map(slim) };
    }),

  team: protectedProcedure
    .input(z.object({ projectId: z.string().min(1), runId: z.string().min(1).nullable() }))
    .query(async ({ input, ctx }) => {
      const project = await ownedProject(input.projectId, ctx.auth.userId);
      return readTeamWorkflow(project, input.runId);
    }),

  lessons: protectedProcedure.query(async ({ ctx }) =>
    prisma.lesson.findMany({
      where: { userId: ctx.auth.userId },
      orderBy: [{ active: "desc" }, { hits: "desc" }, { lastSeenAt: "desc" }],
    }),
  ),

  addLesson: protectedProcedure
    .input(
      z.object({
        text: z.string().trim().min(5).max(400),
        scope: z.enum(["global", "model", "repo", "project"]),
        scopeKey: z.string().trim().max(300).default(""),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (input.scope !== "global" && !input.scopeKey) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Say which model, repository or project this lesson is for." });
      }
      const key = `user:${Date.now().toString(36)}`;
      return prisma.lesson.create({
        data: { userId: ctx.auth.userId, scope: input.scope, scopeKey: input.scope === "global" ? "" : input.scopeKey, key, text: input.text, source: "user" },
      });
    }),

  setLessonActive: protectedProcedure
    .input(z.object({ id: z.string().min(1), active: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const r = await prisma.lesson.updateMany({ where: { id: input.id, userId: ctx.auth.userId }, data: { active: input.active } });
      if (!r.count) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
      return { ok: true };
    }),

  removeLesson: protectedProcedure.input(z.object({ id: z.string().min(1) })).mutation(async ({ input, ctx }) => {
    const r = await prisma.lesson.deleteMany({ where: { id: input.id, userId: ctx.auth.userId } });
    if (!r.count) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
    return { ok: true };
  }),
});
