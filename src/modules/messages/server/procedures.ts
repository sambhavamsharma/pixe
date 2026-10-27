import { runProjectTask } from "@/agent";
import { prisma } from "@/lib/db"
import { isRunActive } from "@/lib/run-context";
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
            if (isRunActive(input.projectId)) {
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
            void runProjectTask({
                projectId: input.projectId,
                value: input.value,
            }).catch((e) => console.error("agent task failed", e));

            return createdMessage;
        }),
    });