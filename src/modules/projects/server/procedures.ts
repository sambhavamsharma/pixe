import { runProjectTask } from "@/agent";
import { prisma } from "@/lib/db"
import { consumeCredits } from "@/lib/usage";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init"
import { TRPCError } from "@trpc/server";
import { generateSlug } from "random-word-slugs"

import { z } from "zod"


/** owner/repo from a clone URL, used as the project name. */
const repoName = (url: string): string | null => {
    let cleaned = url.trim();
    if (cleaned.endsWith(".git")) cleaned = cleaned.slice(0, -4);
    if (cleaned.endsWith("/")) cleaned = cleaned.slice(0, -1);
    // Works for both https://host/owner/repo and git@host:owner/repo
    const parts = cleaned.split("/").flatMap((p) => p.split(":")).filter(Boolean);
    if (parts.length < 2) return null;
    return parts.slice(-2).join("/");
};

/** A short project name taken from the first thing the user said. */
const titleFromPrompt = (value: string): string | null => {
    const clean = value.trim().replace(/\s+/g, " ");
    if (!clean) return null;
    const words = clean.split(" ").slice(0, 6).join(" ");
    return words.length > 48 ? words.slice(0, 48) + "..." : words;
};

export const projectsRouter = createTRPCRouter({
    getOne: protectedProcedure
    .input(z.object({
        id: z.string().min(1, { message: "Id is required" })
    }))
    .query(async ({ input, ctx }) => {
        const existingproject = await prisma.project.findUnique({
            where: {
                id: input.id,
                userId: ctx.auth.userId,
            }
        });

        if (!existingproject) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
        }

        return existingproject;
    }),
    remove: protectedProcedure
    .input(z.object({
        id: z.string().min(1, { message: "Id is required" })
    }))
    .mutation(async ({ input, ctx }) => {
        // Scoped to the caller, so an id alone is not enough to delete someone
        // else's project.
        const existing = await prisma.project.findUnique({
            where: { id: input.id, userId: ctx.auth.userId },
            select: { id: true },
        });

        if (!existing) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
        }

        // Messages cascade from the project and fragments from the message, but
        // ActivityEvent has no foreign key - only a projectId column - so it is
        // not covered by the cascade and would be left orphaned.
        await prisma.$transaction([
            prisma.activityEvent.deleteMany({ where: { projectId: input.id } }),
            prisma.project.delete({ where: { id: input.id } }),
        ]);

        return { id: input.id };
    }),
    getMany: protectedProcedure
    .query(async ({ ctx }) => {
        const projects = await prisma.project.findMany({
            where: {
                userId: ctx.auth.userId,
            },
            orderBy: {
                updatedAt: "desc",
            }
        });

        return projects;
    }),
    // Live trace of the current run, polled by the UI so the user can see
    // what the agent is doing instead of staring at a spinner.
    activity: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .query(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true },
            });
            if (!project) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }

            return prisma.activityEvent.findMany({
                where: { projectId: input.projectId },
                orderBy: { createdAt: "asc" },
                take: 100,
            });
        }),
    create: protectedProcedure
        .input(
            z.object({
                value: z.string()
                    .min(1, { message: "Value is required" })
                    .max(10000, { message: "Value is too long" }),
                mode: z.enum(["chat", "website", "repo"]).default("chat"),
                // Only required in repo mode; website mode builds from scratch.
                repoUrl: z.string().max(500).optional(),
                baseBranch: z.string().max(200).optional(),
            }).refine(
                (v) => {
                    if (v.mode !== "repo") return true;
                    const t = (v.repoUrl ?? "").trim();
                    return t.startsWith("http") || t.startsWith("git@");
                },
                {
                    path: ["repoUrl"],
                    message: "Enter an https:// or git@ repository URL",
                },
            ),
        )
        .mutation(async ({ input,ctx }) => {

             try {
                // Chat is a conversation, not a generation - it costs no credit.
                if (input.mode !== "chat") {
                    await consumeCredits();
                }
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
            

            const createdProject = await prisma.project.create({
                data: {
                    userId: ctx.auth.userId,
                    name:
                        (input.mode === "repo"
                            ? repoName(input.repoUrl ?? "")
                            : titleFromPrompt(input.value)) ??
                        generateSlug(2, { format: "kebab" }),
                    mode: input.mode,
                    repoUrl: input.mode === "repo" ? input.repoUrl?.trim() : null,
                    baseBranch: input.baseBranch?.trim() || "main",
                    messages: {
                        create: {
                            content: input.value,
                            role: "USER",
                            type: "RESULT",
                        }
                    }
                }
            });

            // Run the agent in the background; the client follows progress via
            // the activity feed and the messages list, so we do not await it.
            void runProjectTask({
                projectId: createdProject.id,
                value: input.value,
            }).catch((e) => console.error("agent task failed", e));

            return createdProject;
        }),
    });