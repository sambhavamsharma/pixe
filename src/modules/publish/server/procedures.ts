import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { localSandboxDirs, workspaceIsSeeded } from "@/inngest/sandbox";
import prisma from "@/lib/db";
import { archiveVerification, CHECKS_RUNNING_MESSAGE, exportGate, gateAllows } from "@/lib/export-gate";
import { deployLinks, GitHubPublishError, publishToGitHub, repoNameFor } from "@/lib/github-publish";
import { collectProjectFiles } from "@/lib/project-archive";
import { isProjectBusy } from "@/lib/jobs";
import { readLiveFiles } from "@/lib/run-context";
import type { AssetManifestEntry } from "@/lib/taste/types";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * Publishing beyond Vercel: a GitHub repository of the user's own, from which
 * Netlify, Cloudflare Pages or Vercel can deploy it. Gated exactly like the
 * download and the Vercel deploy (src/lib/export-gate.ts), because it is an
 * export too.
 */

const PUBLISHED_LABEL = "Published to GitHub";

async function ownedWebsite(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true, name: true, mode: true } });
  if (!project || project.mode !== "website") throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project;
}

export const publishRouter = createTRPCRouter({
  /** What the publish menu can offer, and where this project was last published. */
  status: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    const project = await ownedWebsite(input.projectId, ctx.auth.userId);
    const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId }, select: { githubToken: true, vercelToken: true } });
    const last = await prisma.activityEvent.findFirst({
      where: { projectId: project.id, label: PUBLISHED_LABEL },
      orderBy: { createdAt: "desc" },
      select: { detail: true, createdAt: true },
    });
    const repoUrl = last?.detail?.startsWith("https://github.com/") ? last.detail : null;
    return {
      hasGithubToken: Boolean(settings?.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim()),
      hasVercelToken: Boolean(settings?.vercelToken?.trim() || process.env.VERCEL_TOKEN?.trim()),
      suggestedRepoName: repoNameFor(project.name),
      repoUrl,
      publishedAt: last?.createdAt ?? null,
      links: repoUrl ? deployLinks(repoUrl) : null,
    };
  }),

  github: protectedProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        repoName: z.string().min(1).max(100),
        private: z.boolean().default(true),
        acknowledge: z.enum(["none", "warnings", "blocking"]).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const project = await ownedWebsite(input.projectId, ctx.auth.userId);
      if (await isProjectBusy(project.id)) throw new TRPCError({ code: "CONFLICT", message: CHECKS_RUNNING_MESSAGE });

      const gate = await exportGate(project.id);
      if (!gateAllows(gate.requires, input.acknowledge)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            gate.requires === "warnings"
              ? "This build passed with warnings. Accept them to publish it."
              : "This build is not verified (" + (gate.stale ? "it changed since verification" : gate.outcome.replace(/_/g, " ")) + "). Confirm to publish it anyway.",
        });
      }

      const settings = await prisma.settings.findUnique({ where: { userId: ctx.auth.userId }, select: { githubToken: true } });
      const token = settings?.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim();
      if (!token) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Add a GitHub token in Settings first." });

      const fragment = await prisma.fragment.findFirst({
        where: { message: { projectId: project.id } },
        orderBy: { createdAt: "desc" },
        select: { files: true, assetManifest: true },
      });
      const files = { ...((fragment?.files ?? {}) as Record<string, string>), ...(await readLiveFiles(project.id)) };
      if (!Object.keys(files).length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "There is nothing built to publish yet." });
      const manifest = Array.isArray(fragment?.assetManifest) ? (fragment.assetManifest as unknown as AssetManifestEntry[]) : [];
      const dirs = localSandboxDirs(project.id);

      const archive = await collectProjectFiles({
        name: project.name,
        files,
        templateDir: dirs?.template ?? null,
        workspaceDir: dirs?.workspace ?? null,
        ownsWorkspace: await workspaceIsSeeded(project.id),
        verification: archiveVerification(gate),
        credits: manifest.filter((a) => a.attribution && !/^(cc0|pdm)/i.test(a.license ?? "")).map((a) => a.attribution as string),
      });

      try {
        const result = await publishToGitHub({
          token,
          repoName: input.repoName,
          private: input.private,
          description: `${project.name} - built with Pixe`,
          files: archive,
          message: `Publish ${project.name} from Pixe`,
        });
        await prisma.activityEvent.create({ data: { projectId: project.id, phase: "done", label: PUBLISHED_LABEL, detail: result.url } });
        return { ...result, links: deployLinks(result.url) };
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof GitHubPublishError ? e.message : "Publishing to GitHub failed." });
      }
    }),
});
