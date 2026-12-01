import { prisma } from "@/lib/db"
import { CHAT_INTENTS } from "@/lib/chat-intent";
import { JobError, projectActivity, takeProjectFor } from "@/lib/jobs";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init"
import { TRPCError } from "@trpc/server";

import { z } from "zod"
import { MAX_PROMPT_CHARS } from "@/lib/limits";

export const messagesRouter = createTRPCRouter({
    getMany: protectedProcedure
    .input(
            z.object({
                projectId: z.string().min(1, { message: "Project ID is required" }),
            }),
        )
    .query(async ({ input, ctx }) => {
        const messages = await prisma.message.findMany({
            where: {
                projectId: input.projectId,
                project: {
                    userId: ctx.auth.userId,
                }
            },
            include: {
                fragment: true,
            },
            orderBy: {
                updatedAt: "asc",
            }
        });

        return messages;
    }),
    create: protectedProcedure
        .input(
            z.object({
                value: z.string()
                    .min(1, { message: "Value is required" })
                    .max(MAX_PROMPT_CHARS, { message: "Value is too long" }),
                projectId: z.string().min(1, { message: "Project ID is required" }),
                // Chat only: which team answers (src/lib/chat-intent.ts). Omitted = auto.
                intent: z.enum(CHAT_INTENTS).optional(),
            }),
        )
        .mutation(async ({ input, ctx }) => {
            const existingproject = await prisma.project.findUnique({
                where: {
                    id: input.projectId,
                    userId: ctx.auth.userId,
                },
            });

            if (!existingproject) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found"});
            }

            /*
             * The same guard `resume` uses. Without it, a double-submit or a
             * second tab sending a message mid-run starts two runProjectTask
             * calls against one project - racing on liveFiles/liveProgress, and
             * in local-sandbox mode both builds share the one workspace on
             * disk, so a second run corrupts the first one's files.
             */
            /*
             * The one exception: the last build's result is already shown and
             * only its background checks are still going. Those are about a
             * version the user has moved past, so the new message stops them
             * and its build is queued behind them - instead of refusing for
             * minutes. The worker runs it once they have stopped.
             */
            const activity = await projectActivity(input.projectId);
            if (activity.busy && !activity.claimable) {
                throw new TRPCError({ code: "CONFLICT", message: "This project is already running." });
            }

            const createdMessage = await prisma.message.create({
                data: {
                    projectId: existingproject.id,
                    content: input.value,
                    role: "USER",
                    type: "RESULT",
                },
            });

            // The worker runs it (src/worker/); the client follows progress via
            // the activity feed and the messages list.
            await takeProjectFor(input.projectId, "project-task", { value: input.value, ...(input.intent ? { intent: input.intent } : {}) }, "This project is already running.").catch((e) => {
                throw new TRPCError({ code: e instanceof JobError ? e.code : "INTERNAL_SERVER_ERROR", message: (e as Error).message });
            });

            return createdMessage;
        }),
    });