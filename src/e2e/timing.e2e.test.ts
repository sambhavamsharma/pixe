import { afterAll, describe, expect, it } from "vitest";

import { buildBackend } from "@/agent/backend-builder";
import * as sandboxModule from "@/inngest/sandbox";
import { createSandbox, getSandboxUrl, localSandboxDirs, readServerLog, setSandboxOwner, stopPreviewServer } from "@/inngest/sandbox";
import { deriveAppSpec } from "@/lib/app-spec/derive";
import prisma from "@/lib/db";
import { saveQualityScreenshot } from "@/lib/quality-artifacts";
import { readLiveFiles } from "@/lib/run-context";
import type { VerifyTarget } from "@/lib/verification/context";
import { runVerification } from "@/lib/verification/run";

/*
 * How long the parts of a website build that need no model take, so a change
 * meant to make builds faster can be measured before and after without a
 * provider: a fresh workspace coming up, the quick checks the build agents
 * run, and the full suite that gates download and deploy.
 *
 *   npx vitest run --config vitest.e2e.config.mts src/e2e/timing.e2e.test.ts
 *
 * Prints one TIMING line per stage. Each run is a new project, so every
 * workspace starts cold.
 */

const PROMPT =
  "Build a customer management app where each user signs in and manages their own customers - add, edit, search and delete them.";

let projectId = "";

afterAll(async () => {
  if (projectId) await stopPreviewServer(projectId).catch(() => {});
});

describe("build timing", () => {
  it("times sandbox start, quick checks and full verification", async () => {
    const spec = deriveAppSpec(PROMPT, "Timing Desk")!;
    const project = await prisma.project.create({
      data: { name: "Timing Desk", userId: "timing-user", mode: "website", generation: 1, appSpec: JSON.stringify(spec) },
    });
    projectId = project.id;

    const timings: Record<string, number> = {};
    const time = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      const t0 = Date.now();
      try {
        return await fn();
      } finally {
        timings[label] = Date.now() - t0;
        console.log(`TIMING ${label} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      }
    };

    const t0 = Date.now();
    const sandbox = await time("sandbox-usable", () => createSandbox(projectId));
    await time("backend-generated", () => buildBackend({ projectId, sandbox, spec, mode: "full", log: async () => {} }));
    await setSandboxOwner(projectId);
    // Present only once the server is started in the background.
    const whenReady = (sandboxModule as { whenServerReady?: (id: string) => Promise<unknown> }).whenServerReady;
    await time("server-ready-wait", async () => whenReady?.(projectId));

    const target = async (): Promise<VerifyTarget> => ({
      projectId,
      sandbox,
      previewUrl: getSandboxUrl(sandbox),
      files: await readLiveFiles(projectId),
      readServerLog: (n) => readServerLog(projectId, n),
      dirs: localSandboxDirs(projectId),
      appSpec: spec,
      settleMs: 2500,
      saveScreenshot: (png) => saveQualityScreenshot(png),
    });

    const quick = await time("quick-verification", async () => runVerification(await target(), { mode: "quick" }));
    timings["setup+quick"] = Date.now() - t0;
    const full = await time("full-verification", async () => runVerification(await target(), { mode: "full" }));
    timings["setup+quick+full"] = Date.now() - t0;

    const slowest = [...full.checks].sort((a, b) => b.durationMs - a.durationMs).slice(0, 6);
    console.log(`TIMING slowest checks: ${slowest.map((c) => `${c.id}=${(c.durationMs / 1000).toFixed(0)}s`).join(", ")}`);
    console.log(`TIMING outcomes quick=${quick.outcome} full=${full.outcome}`);
    console.log("TIMING_JSON " + JSON.stringify(timings));
    expect(full.checks.length).toBeGreaterThan(0);
  });
});
