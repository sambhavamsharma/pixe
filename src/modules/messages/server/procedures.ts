import { runProjectTask } from "@/agent";
import { prisma } from "@/lib/db"
import { claimFromBackground, isRunActive, markRunActive } from "@/lib/run-context";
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
             * and runs once they have - instead of refusing for minutes.
             */
            const takeover = claimFromBackground(input.projectId);
            if (!takeover && isRunActive(input.projectId)) {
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

            // Run the agent in the background; the client follows progress via
            // the activity feed and the messages list, so we do not await it.
            void (async () => {
                if (takeover) {
                    await takeover;
                    // Claimed before runProjectTask's first await, so nothing
                    // slips in between the background work ending and this run.
                    markRunActive(input.projectId);
                }
                await runProjectTask({
                    projectId: input.projectId,
                    value: input.value,
                });
            })().catch((e) => console.error("agent task failed", e));

            return createdMessage;
        }),
    });