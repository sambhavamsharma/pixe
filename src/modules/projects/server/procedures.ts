import { prisma } from "@/lib/db"
import { readLiveFiles } from "@/lib/run-context";
import { enqueueJob, isProjectBusy, JobError, projectActivity, requestStop, runJob, takeProjectFor } from "@/lib/jobs";
import {
    localSandboxDirs,
    workspaceIsSeeded,
} from "@/inngest/sandbox";
import { DeployError, deployToVercel } from "@/lib/deploy";
import { archiveVerification, CHECKS_RUNNING_MESSAGE, exportGate, gateAllows } from "@/lib/export-gate";
import { recoverInterruptedRuns } from "@/lib/run-records";
import type { AssetManifestEntry } from "@/lib/taste/types";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init"
import { TRPCError } from "@trpc/server";
import { generateSlug } from "random-word-slugs"

import { z } from "zod"
import { MAX_PROMPT_CHARS } from "@/lib/limits";
import { deriveAppSpec, finalizeEditedSpec, staticSpec } from "@/lib/app-spec/derive";
import { openPullRequest, PullRequestError } from "@/lib/github-pr";
import { offerFor } from "@/lib/local-fallback";

/**
 * Taste Engine input, as chosen by the user (style pickers, sliders, free
 * text). Optional throughout - an absent field means "let the engine infer
 * it," never a validation failure. See src/lib/taste/types.ts TasteInput,
 * which this mirrors.
 */
/**
 * Issues are stored as JSON text (SQLite), and are read back defensively:
 * a row written by an older shape must not break the panel that shows it.
 */
function parseIssues(
    raw: string,
): { description: string; fix: string; severity: string }[] {
    try {
        const parsed: unknown = JSON.parse(raw || "[]");
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((i): i is Record<string, unknown> => Boolean(i) && typeof i === "object")
            .map((i) => ({
                description: String(i.description ?? ""),
                fix: String(i.fix ?? ""),
                severity: String(i.severity ?? "medium"),
            }))
            .filter((i) => i.description);
    } catch {
        return [];
    }
}

const tasteInputSchema = z.object({
    styleKeys: z.array(z.string()).max(2).optional(),
    blend: z.record(z.string(), z.number().min(0).max(1)).optional(),
    sliders: z.object({
        boldness: z.number().min(0).max(100),
        minimalism: z.number().min(0).max(100),
        experimentation: z.number().min(0).max(100),
        motion: z.number().min(0).max(100),
    }).partial().optional(),
    freeText: z.string().max(500).optional(),
    industry: z.string().max(80).optional(),
    audience: z.string().max(200).optional(),
});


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

        // A run a restart killed is reported, not left spinning.
        if (await recoverInterruptedRuns(existingproject.id)) {
            return prisma.project.findUniqueOrThrow({ where: { id: existingproject.id } });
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
        if (project?.liveProgress && !(await isProjectBusy(input.projectId))) {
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
    /**
     * What the Visual Critique Loop saw and said, for the review panel.
     *
     * Only this project's rounds, and only for its owner - the screenshot is
     * a picture of a site that has not necessarily been published.
     */
    critiqueRounds: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .query(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true },
            });
            if (!project) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }

            const rounds = await prisma.critiqueRound.findMany({
                where: { projectId: input.projectId },
                orderBy: { round: "asc" },
            });

            return rounds.map((r) => ({
                id: r.id,
                round: r.round,
                screenshot: r.screenshot,
                verdict: r.verdict,
                outcome: r.outcome,
                createdAt: r.createdAt,
                issues: parseIssues(r.issues),
            }));
        }),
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

            // The worker passes it to the run within a second (src/worker/consumer.ts).
            await requestStop(input.projectId);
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
     * Each project has its own workspace now, so this is no longer about one
     * project displacing another - it is about a workspace that has never
     * been built in, or was cleaned up. The finished files are in the
     * fragment either way, so they are written back.
     *
     * Never while a run is going: restoring underneath a build would delete
     * the files it is still writing.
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
            /*
             * Only this project's own run matters now. Workspaces are
             * per-project, so another project building cannot disturb this
             * one's files - that check existed because they shared a directory.
             */
            if (await isProjectBusy(input.projectId)) {
                return { restored: false, sandboxUrl: null };
            }
            // The worker owns every preview server and workspace write (src/worker/).
            try {
                return await runJob<{ restored: boolean; sandboxUrl: string | null }>(
                    input.projectId,
                    "restore-preview",
                    {},
                    "This project is busy.",
                    5 * 60_000,
                );
            } catch (e) {
                console.warn("[projects] restorePreview:", (e as Error).message);
                return { restored: false, sandboxUrl: null };
            }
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
    /**
     * Deploy a generated site to the user's own Vercel account.
     *
     * The token is read here and handed straight to the deploy call - it is
     * never returned to the browser, never logged, and never put in a URL.
     * The user presses Deploy; nothing deploys on its own.
     */
    deploy: protectedProcedure
        .input(z.object({
            projectId: z.string().min(1),
            /** What the user accepted about the verification state - see src/lib/export-gate.ts. */
            acknowledge: z.enum(["none", "warnings", "blocking"]).optional(),
        }))
        .mutation(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true, name: true, mode: true },
            });
            if (!project || project.mode !== "website") {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }
            if (await isProjectBusy(input.projectId)) {
                throw new TRPCError({
                    code: "CONFLICT",
                    message: CHECKS_RUNNING_MESSAGE,
                });
            }

            // The same gate as the download, enforced here rather than by the button.
            const gate = await exportGate(input.projectId);
            if (!gateAllows(gate.requires, input.acknowledge)) {
                throw new TRPCError({
                    code: "PRECONDITION_FAILED",
                    message:
                        gate.requires === "warnings"
                            ? "This build passed with warnings. Accept them to deploy it."
                            : "This build is not verified (" + (gate.stale ? "it changed since verification" : gate.outcome.replace(/_/g, " ")) + "). Confirm to deploy it anyway.",
                });
            }

            const settings = await prisma.settings.findUnique({
                where: { userId: ctx.auth.userId },
                select: { vercelToken: true },
            });
            const token =
                settings?.vercelToken?.trim() || process.env.VERCEL_TOKEN?.trim();
            if (!token) {
                throw new TRPCError({
                    code: "PRECONDITION_FAILED",
                    message: "Add a Vercel token in Settings first.",
                });
            }

            const fragment = await prisma.fragment.findFirst({
                where: { message: { projectId: input.projectId } },
                orderBy: { createdAt: "desc" },
                select: { files: true, assetManifest: true },
            });
            const files = {
                ...((fragment?.files ?? {}) as Record<string, string>),
                ...(await readLiveFiles(input.projectId)),
            };
            if (!Object.keys(files).length) {
                throw new TRPCError({
                    code: "PRECONDITION_FAILED",
                    message: "There is nothing built to deploy yet.",
                });
            }

            const manifest = Array.isArray(fragment?.assetManifest)
                ? (fragment.assetManifest as unknown as AssetManifestEntry[])
                : [];
            const dirs = localSandboxDirs(input.projectId);

            try {
                const result = await deployToVercel({
                    token,
                    projectName: project.name,
                    archive: {
                        name: project.name,
                        files,
                        templateDir: dirs?.template ?? null,
                        workspaceDir: dirs?.workspace ?? null,
                        ownsWorkspace: await workspaceIsSeeded(input.projectId),
                        verification: archiveVerification(gate),
                        credits: manifest
                            .filter((a) => a.attribution && !/^(cc0|pdm)\b/i.test(a.license ?? ""))
                            .map((a) => a.attribution as string),
                    },
                });

                await prisma.activityEvent.create({
                    data: {
                        projectId: input.projectId,
                        phase: "done",
                        label: "Deployed",
                        detail: result.url,
                    },
                });
                return result;
            } catch (e) {
                // Vercel's own message is the useful part ("invalid token",
                // "too many deployments"); a generic failure hides it.
                const message =
                    e instanceof DeployError ? e.message : "The deploy failed.";
                throw new TRPCError({ code: "BAD_REQUEST", message });
            }
        }),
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

            const activity = await projectActivity(input.projectId);
            if (activity.busy && !activity.claimable) {
                throw new TRPCError({ code: "CONFLICT", message: "This project is already running." });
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

            // Continue after a partial result may arrive while its checks still run;
            // those stop and the build is queued behind them, as for a new message.
            await takeProjectFor(input.projectId, "project-task", { value: lastUser.content }, "This project is already running.").catch((e) => {
                throw new TRPCError({ code: e instanceof JobError ? e.code : "INTERNAL_SERVER_ERROR", message: (e as Error).message });
            });

            return { ok: true };
        }),
    create: protectedProcedure
        .input(
            z.object({
                value: z.string()
                    .min(1, { message: "Value is required" })
                    .max(MAX_PROMPT_CHARS, { message: "Value is too long" }),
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
                /** Only meaningful in website mode; ignored otherwise. */
                taste: tasteInputSchema.optional(),
                /** Website mode: "fast" halves the model calls - see Project.speed. */
                speed: z.enum(["polished", "fast"]).optional(),
                /** Website mode: saved components to build the site around (a starter). */
                starterComponentIds: z.array(z.string().min(1).max(64)).max(6).optional(),
                /**
                 * Website mode: what the user agreed to in "Here's what I'll
                 * build". An app spec they confirmed (possibly edited), or
                 * "static" for a plain website with no database. Absent, the
                 * build derives one itself as before.
                 */
                plan: z
                    .union([
                        z.object({ kind: z.literal("app"), spec: z.unknown() }),
                        z.object({ kind: z.literal("static") }),
                    ])
                    .optional(),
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
            const name =
                (input.mode === "repo"
                    ? repoName(input.repoUrl ?? "")
                    : titleFromPrompt(input.value)) ??
                generateSlug(2, { format: "kebab" });

            // A plan the user confirmed is validated here, where a bad edit can still be answered.
            let appSpec: string | null = null;
            if (input.mode === "website" && input.plan) {
                if (input.plan.kind === "static") {
                    appSpec = JSON.stringify(staticSpec(name, input.value));
                } else {
                    const checked = finalizeEditedSpec(input.plan.spec);
                    if (!checked.ok) {
                        throw new TRPCError({ code: "BAD_REQUEST", message: checked.errors.slice(0, 6).join("; ") });
                    }
                    appSpec = JSON.stringify(checked.spec);
                }
            }

            /*
             * Starter components must be the user's own. Ids arrive from the
             * browser, and the build pastes their source into its prompt - an
             * id of someone else's component would be a way to read it.
             */
            let starterComponentIds: string | null = null;
            if (input.mode === "website" && input.starterComponentIds?.length) {
                const owned = await prisma.savedComponent.findMany({
                    where: { id: { in: input.starterComponentIds }, userId: ctx.auth.userId },
                    select: { id: true },
                });
                if (owned.length !== new Set(input.starterComponentIds).size) {
                    throw new TRPCError({ code: "BAD_REQUEST", message: "Some of those components are not in your gallery any more." });
                }
                starterComponentIds = JSON.stringify(owned.map((c) => c.id));
            }

            const createdProject = await prisma.project.create({
                data: {
                    userId: ctx.auth.userId,
                    name,
                    mode: input.mode,
                    speed: input.mode === "website" ? input.speed ?? "polished" : "polished",
                    appSpec,
                    starterComponentIds,
                    repoUrl: input.mode === "repo" ? input.repoUrl?.trim() : null,
                    baseBranch: input.baseBranch?.trim() || "main",
                    tasteInput:
                        input.mode === "website" && input.taste
                            ? JSON.stringify(input.taste)
                            : null,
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
                await enqueueJob(createdProject.id, "project-task", { value: input.value });
            }

            return createdProject;
        }),

    /**
     * "Here's what I'll build": the app a website request would get - its
     * records, fields and sign-in - decided by the same rules the build uses,
     * before anything is created. Null for a request that is a plain website.
     * Pure and instant: no model, nothing stored.
     */
    planPreview: protectedProcedure
        .input(z.object({ value: z.string().min(1).max(MAX_PROMPT_CHARS) }))
        .query(({ input }) => {
            return { spec: deriveAppSpec(input.value, titleFromPrompt(input.value) ?? "App") };
        }),

    /** Fast or polished, for this project's next builds. */
    setSpeed: protectedProcedure
        .input(z.object({ projectId: z.string().min(1), speed: z.enum(["polished", "fast"]) }))
        .mutation(async ({ input, ctx }) => {
            const updated = await prisma.project.updateMany({
                where: { id: input.projectId, userId: ctx.auth.userId },
                data: { speed: input.speed },
            });
            if (!updated.count) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            return { speed: input.speed };
        }),

    /**
     * Updates an existing project's taste profile. Does not itself start a
     * run - the change takes effect on the next message, which recomputes the
     * Design Direction (see the tasteChanged check in run-website-task.ts)
     * and re-runs the design pass and visual critique, but not planning or
     * scaffolding: the site's structure stays put, only its visual language
     * changes.
     */
    updateTaste: protectedProcedure
        .input(z.object({
            projectId: z.string().min(1),
            taste: tasteInputSchema,
        }))
        .mutation(async ({ input, ctx }) => {
            const existing = await prisma.project.findUnique({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true, mode: true },
            });
            if (!existing) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }
            if (existing.mode !== "website") {
                throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Taste only applies to website-mode projects",
                });
            }

            await prisma.project.update({
                where: { id: input.projectId },
                data: { tasteInput: JSON.stringify(input.taste) },
            });

            return { ok: true };
        }),

    /**
     * Whether to offer running the failed message on a local model - see
     * src/lib/local-fallback.ts. Only after a run that ended in an error;
     * nothing is offered otherwise.
     */
    localFallback: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .query(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true, mode: true },
            });
            if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });

            const last = await prisma.message.findFirst({
                where: { projectId: project.id, role: "ASSISTANT" },
                orderBy: { createdAt: "desc" },
                select: { type: true },
            });
            if (last?.type !== "ERROR") return null;

            const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
            return offerFor(settings, project.mode);
        }),

    /**
     * Run the latest message once on the local model the user just accepted.
     *
     * The model is checked again here rather than taken from the browser: the
     * offer is what was verified to work, and nothing else may be run under
     * it. Settings are not changed - the next message uses them as before.
     */
    runLocally: protectedProcedure
        .input(z.object({ projectId: z.string().min(1), model: z.string().min(1).max(200) }))
        .mutation(async ({ input, ctx }) => {
            const project = await prisma.project.findFirst({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { id: true, mode: true },
            });
            if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });

            const activity = await projectActivity(project.id);
            if (activity.busy && !activity.claimable) {
                throw new TRPCError({ code: "CONFLICT", message: "This project is already running." });
            }

            const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId } });
            const offer = await offerFor(settings, project.mode);
            if (!offer.available || offer.model !== input.model) {
                throw new TRPCError({
                    code: "PRECONDITION_FAILED",
                    message: offer.reason ?? "That local model is no longer available - reopen the project to check again.",
                });
            }

            const lastUser = await prisma.message.findFirst({
                where: { projectId: project.id, role: "USER" },
                orderBy: { createdAt: "desc" },
            });
            if (!lastUser) throw new TRPCError({ code: "BAD_REQUEST", message: "There is no message to run." });

            // The key error is answered by this run; left in place it would
            // sit above the new result as if that had failed too.
            const lastError = await prisma.message.findFirst({
                where: { projectId: project.id, role: "ASSISTANT", type: "ERROR" },
                orderBy: { createdAt: "desc" },
                select: { id: true, createdAt: true },
            });
            if (lastError && lastError.createdAt > lastUser.createdAt) {
                await prisma.message.delete({ where: { id: lastError.id } });
            }

            await takeProjectFor(
                project.id,
                "project-task",
                { value: lastUser.content, providerOverride: { provider: "ollama", model: offer.model } },
                "This project is already running.",
            ).catch((e) => {
                throw new TRPCError({ code: e instanceof JobError ? e.code : "INTERNAL_SERVER_ERROR", message: (e as Error).message });
            });
            return { ok: true, model: offer.model };
        }),

    /**
     * Open a pull request from the branch a repo run pushed.
     *
     * Only on request, never as part of a run: a pull request notifies the
     * repository's collaborators and can start their CI. The token is read
     * here and never leaves the server, and only ever goes to GitHub itself
     * (src/lib/github-hosts.ts).
     */
    openPullRequest: protectedProcedure
        .input(z.object({
            fragmentId: z.string().min(1),
            title: z.string().trim().min(1).max(250),
            body: z.string().max(60_000),
            draft: z.boolean(),
        }))
        .mutation(async ({ input, ctx }) => {
            const fragment = await prisma.fragment.findFirst({
                where: { id: input.fragmentId, message: { project: { userId: ctx.auth.userId } } },
                select: {
                    id: true,
                    pushedBranch: true,
                    pullRequestUrl: true,
                    message: { select: { project: { select: { id: true, mode: true, repoUrl: true, baseBranch: true } } } },
                },
            });
            const project = fragment?.message.project;
            if (!fragment || !project || project.mode !== "repo") {
                throw new TRPCError({ code: "NOT_FOUND", message: "Change not found" });
            }
            if (fragment.pullRequestUrl) return { url: fragment.pullRequestUrl, existing: true };
            if (!fragment.pushedBranch || !project.repoUrl) {
                throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This change was not pushed, so there is no branch to open a pull request from." });
            }

            const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId }, select: { githubToken: true } });
            const token = settings?.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim();
            if (!token) {
                throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Add a GitHub token in Settings first." });
            }

            try {
                const pr = await openPullRequest({
                    repoUrl: project.repoUrl,
                    token,
                    head: fragment.pushedBranch,
                    base: project.baseBranch,
                    title: input.title,
                    body: input.body,
                    draft: input.draft,
                });
                await prisma.fragment.update({ where: { id: fragment.id }, data: { pullRequestUrl: pr.url } });
                await prisma.activityEvent
                    .create({ data: { projectId: project.id, phase: "done", label: pr.existing ? "Found the open pull request" : "Opened a pull request", detail: pr.url } })
                    .catch(() => {});
                return { url: pr.url, existing: pr.existing };
            } catch (e) {
                throw new TRPCError({
                    code: e instanceof PullRequestError ? "BAD_REQUEST" : "INTERNAL_SERVER_ERROR",
                    message: (e as Error).message,
                });
            }
        }),

    getTaste: protectedProcedure
        .input(z.object({ projectId: z.string().min(1) }))
        .query(async ({ input, ctx }) => {
            const project = await prisma.project.findUnique({
                where: { id: input.projectId, userId: ctx.auth.userId },
                select: { tasteInput: true, designDirection: true },
            });
            if (!project) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
            }

            const taste = parseJsonOrNull(project.tasteInput);
            const cached = parseJsonOrNull<{ direction?: unknown }>(project.designDirection);

            return { taste, direction: cached?.direction ?? null };
        }),
    });

function parseJsonOrNull<T = unknown>(raw: string | null): T | null {
    if (!raw) return null;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}