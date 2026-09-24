import { runProjectTask } from "@/agent";
import { prisma } from "@/lib/db"
import { isRunActive, requestCancel } from "@/lib/run-context";
import {
    restoreProjectFiles,
    sandboxOwner,
} from "@/inngest/sandbox";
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
    rename: protectedProcedure
    .input(z.object({
        id: z.string().min(1, { message: "Id is required" }),
        name: z.string().trim().min(1, { message: "Name cannot be empty" }).max(120),
    }))
    .mutation(async ({ input, ctx }) => {
        const existing = await prisma.project.findUnique({
            where: { id: input.id, userId: ctx.auth.userId },
            select: { id: true, updatedAt: true },
        });

        if (!existing) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
        }

        return prisma.project.update({
            where: { id: input.id },
            // updatedAt is @updatedAt, so Prisma would bump it and renaming
            // would jump the conversation up into "Today". Carrying the old
            // value through keeps the list where the user left it.
            data: { name: input.name, updatedAt: existing.updatedAt },
        });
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
    liveFiles: protectedProcedure
    .input(z.object({ projectId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
        const project = await prisma.project.findUnique({
            where: { id: input.projectId, userId: ctx.auth.userId },
            select: { liveFiles: true, liveProgress: true, liveSandboxUrl: true },
        });

        let files: Record<string, string> = {};
        if (project?.liveFiles) {
            try {
                files = JSON.parse(project.liveFiles) as Record<string, string>;
            } catch {
                files = {};
            }
        }

        let progress: {
            turn: number;
            max: number;
            /** Milliseconds, or null until a turn has actually finished. */
            etaMs: number | null;
            elapsedMs: number;
        } | null = null;

        /*
         * A run only exists inside this process, so anything still marked as
         * running that this process does not know about died with a restart.
         * Left alone it spins forever, reporting a turn count from a run that
         * stopped existing.
         */
        if (project?.liveProgress && !isRunActive(input.projectId)) {
            await prisma.project.update({
                where: { id: input.projectId },
                data: { liveProgress: null },
            });
            return {
                files,
                progress: null,
                sandboxUrl: project?.liveSandboxUrl ?? null,
            };
        }

        if (project?.liveProgress) {
            try {
                const p = JSON.parse(project.liveProgress) as {
                    turn: number;
                    max: number;
                    startedAt: number;
                };
                const elapsedMs = Date.now() - p.startedAt;

                /*
                 * Estimated from this run's own pace rather than a fixed guess,
                 * because a turn takes wildly different times on a local 4B and
                 * a hosted 70B. It projects to the loop's ceiling, so it is an
                 * upper bound: the agent usually stops earlier, the moment it
                 * decides it is done.
                 */
                const etaMs =
                    p.turn > 0 && elapsedMs > 0
                        ? Math.max(0, (elapsedMs / p.turn) * (p.max - p.turn))
                        : null;

                progress = { turn: p.turn, max: p.max, etaMs, elapsedMs };
            } catch {
                progress = null;
            }
        }

        return { files, progress, sandboxUrl: project?.liveSandboxUrl ?? null };
    }),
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
    /**
     * Ask the run in progress to stop.
     *
     * Cooperative rather than forced: the flag is read between turns, so the
     * loop ends after the current one instead of being killed mid tool call,
     * which would leave a half-written file or a half-staged index behind.
     * Whatever has been written stays; nothing is committed or published.
     */
    cancel: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .mutation(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true },
            });
            if (!project) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }

            requestCancel(input.projectId);
            await prisma.activityEvent.create({
                data: {
                    projectId: input.projectId,
                    phase: "done",
                    label: "Stopping",
                    detail: "finishing the current step",
                },
            });
            return { ok: true };
        }),
    /**
     * Put an old project's site back in the preview.
     *
     * There is one local workspace and every build resets it, so returning to
     * a project finished earlier showed whatever the last build left behind -
     * usually the untouched Next.js starter page, which reads as the work
     * having been lost. It has not been: the finished files are in the
     * fragment, so they are written back.
     *
     * Only when the workspace is holding something else, and never while a run
     * is going - restoring underneath a build would delete the files it is
     * still writing.
     */
    restorePreview: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .mutation(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true, mode: true },
            });
            if (!project) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }
            if (project.mode !== "website") {
                return { restored: false, sandboxUrl: null };
            }
            if (isRunActive(input.projectId) || (await sandboxOwner()) === input.projectId) {
                return { restored: false, sandboxUrl: null };
            }

            const latest = await prisma.fragment.findFirst({
                where: { message: { projectId: input.projectId } },
                orderBy: { createdAt: "desc" },
                select: { files: true },
            });

            const files = (latest?.files ?? {}) as Record<string, string>;
            if (!Object.keys(files).length) {
                return { restored: false, sandboxUrl: null };
            }

            const sandboxUrl = await restoreProjectFiles(input.projectId, files);
            return { restored: Boolean(sandboxUrl), sandboxUrl };
        }),

    /**
     * Run the latest message again - after a stop, or after a deferred start.
     *
     * Also used for the first run of a project created with `deferRun`, where
     * documents had to be uploaded between creating the project and starting
     * the agent. Same behaviour either way: take the newest user message and
     * set it going.
     *
     * Nothing is replayed: the work a stopped run did is still there - files
     * on disk in the sandbox, commits in the repository workspace - and both
     * runners already carry that forward. So resuming is the original
     * instruction sent again, and the pipeline continues from what it finds
     * rather than starting over.
     *
     * Refuses when a run is already going, so a double click cannot start two
     * runs against one workspace.
     */
    resume: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .mutation(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true },
            });
            if (!project) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }

            if (isRunActive(input.projectId)) {
                throw new TRPCError({
                    code: "CONFLICT",
                    message: "This project is already running.",
                });
            }

            const lastUser = await prisma.message.findFirst({
                where: { projectId: input.projectId, role: "USER" },
                orderBy: { createdAt: "desc" },
            });
            if (!lastUser) {
                throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "There is nothing to resume.",
                });
            }

            /*
             * The stop notice is removed rather than left above the new work.
             * Kept, it reads as though the run stopped twice, and the Resume
             * button would sit there offering to do what has just been done.
             */
            await prisma.message.deleteMany({
                where: { projectId: input.projectId, type: "CANCELLED" },
            });

            void runProjectTask({
                projectId: input.projectId,
                value: lastUser.content,
            }).catch((e) => console.error("resumed task failed", e));

            return { ok: true };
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
                /**
                 * Create the project and its first message, but do not start
                 * the agent yet.
                 *
                 * For documents attached before the project existed: they can
                 * only be uploaded once there is a project to attach them to,
                 * and a run that starts first would answer the opening
                 * question without them. The client uploads, then calls
                 * `resume` to set the same message going.
                 */
                deferRun: z.boolean().optional(),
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
            if (!input.deferRun) {
                void runProjectTask({
                    projectId: createdProject.id,
                    value: input.value,
                }).catch((e) => console.error("agent task failed", e));
            }

            return createdProject;
        }),
    });