import net from "node:net";

import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { IS_LOCAL_SANDBOX, PREVIEW_ON_NETWORK, workspaceFor } from "@/inngest/sandbox";
import prisma from "@/lib/db";
import { findCloudflared, lanAddresses, startTunnel, stopTunnel, tunnelFor } from "@/lib/share";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

/**
 * Share a built site's live preview - see src/lib/share.ts for what the two
 * kinds of link mean and why the public one is opt-in.
 */

async function ownedWebsite(projectId: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true, mode: true } });
  if (!project || project.mode !== "website") throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project;
}

/**
 * Whether anything is listening on the preview port - a tunnel to nothing is
 * a dead link to hand out.
 *
 * A TCP connect, not an HTTP request: a dev server renders the whole page on
 * every GET, measured at 0.07 s, 3.0 s and 5.4 s for the same page in a row,
 * so a request with a timeout said "not running" about a preview that was
 * on screen. Listening is the question, and connecting answers it at once.
 */
function previewRunning(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host: "127.0.0.1" });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(1_500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

export const shareRouter = createTRPCRouter({
  info: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).query(async ({ input, ctx }) => {
    await ownedWebsite(input.projectId, ctx.auth.userId);
    if (!IS_LOCAL_SANDBOX) {
      return { supported: false as const, reason: "Sharing a live preview needs the local sandbox." };
    }
    const port = workspaceFor(input.projectId).port;
    return {
      supported: true as const,
      running: await previewRunning(port),
      // Previews answer only this computer unless PIXE_PREVIEW_HOST opens them up.
      networkEnabled: PREVIEW_ON_NETWORK,
      network: PREVIEW_ON_NETWORK ? lanAddresses().map((ip) => `http://${ip}:${port}`) : [],
      publicLink: tunnelFor(input.projectId),
      publicAvailable: Boolean(findCloudflared()),
    };
  }),

  startPublic: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).mutation(async ({ input, ctx }) => {
    await ownedWebsite(input.projectId, ctx.auth.userId);
    if (!IS_LOCAL_SANDBOX) throw new TRPCError({ code: "BAD_REQUEST", message: "Sharing needs the local sandbox." });
    const port = workspaceFor(input.projectId).port;
    if (!(await previewRunning(port))) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Open the preview first - there is nothing running to share." });
    }
    try {
      return { url: await startTunnel(input.projectId, port) };
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message });
    }
  }),

  stopPublic: protectedProcedure.input(z.object({ projectId: z.string().min(1) })).mutation(async ({ input, ctx }) => {
    await ownedWebsite(input.projectId, ctx.auth.userId);
    return { stopped: stopTunnel(input.projectId) };
  }),
});
