import { runAgentTask } from "@/agent/run-task";
import { prisma } from "@/lib/db"
import { consumeCredits } from "@/lib/usage";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init"
import { TRPCError } from "@trpc/server";

import { z } from "zod"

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
                    .max(10000, { message: "Value is too long" }),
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

            try {
            await consumeCredits();
            } catch (error) {
                if (error instanceof Error) {
                    throw new TRPCError({ code: "BAD_REQUEST", message: "Something went wrong"});
                } else {
                    throw new TRPCError({
                        code: "TOO_MANY_REQUESTS",
                        message: "You have run out of credits"
                    });
                }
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
            void runAgentTask({
                projectId: input.projectId,
                value: input.value,
            }).catch((e) => console.error("agent task failed", e));

            return createdMessage;
        }),
    });