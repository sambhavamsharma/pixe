import fs from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildBackend } from "@/agent/backend-builder";
import { runQualityPipeline } from "@/agent/quality-pipeline";
import { makeAgentRepairer } from "@/agent/repair-agent";
import {
  createSandbox,
  getSandboxUrl,
  localSandboxDirs,
  readServerLog,
  setSandboxOwner,
  stopPreviewServer,
  type PixeSandbox,
} from "@/inngest/sandbox";
import { deriveAppSpec } from "@/lib/app-spec/derive";
import type { AppSpec } from "@/lib/app-spec/schema";
import {
  applyPlan,
  loadCheckpoint,
  manifestOf,
  planRestore,
  readWorkspaceFiles,
  syncLiveFilesAfterRestore,
} from "@/lib/checkpoints";
import prisma from "@/lib/db";
import { verifyExport } from "@/lib/export-check";
import { archiveVerification, exportGate } from "@/lib/export-gate";
import { makeModelFactory } from "@/lib/model";
import { collectProjectFiles } from "@/lib/project-archive";
import { resolveProviderConfig } from "@/lib/providers";
import { saveQualityScreenshot } from "@/lib/quality-artifacts";
import { runRepairLoop } from "@/lib/repair/engine";
import { readLiveFiles } from "@/lib/run-context";
import { agentGatePassed, formatForAgent } from "@/lib/verification/format";
import type { VerifyTarget } from "@/lib/verification/context";
import { runVerification } from "@/lib/verification/run";
import type { CheckResult, VerificationReport } from "@/lib/verification/types";

/*
 * The whole fix-and-verify and backend-builder path against real things: a
 * local sandbox workspace with its own dev server, a generated full-stack app
 * with sign-in, Playwright, the production build, and finally a clean npm
 * install of the export. No model is needed for any of it except the optional
 * agent-repair step (E2E_AGENT=1), which uses the provider saved in Pixe's
 * Settings.
 */

const PROMPT =
  "Build a customer management app where each user signs in and manages their own customers - add, edit, search and delete them.";
const USER = "e2e-user";
const AGENT = process.env.E2E_AGENT === "1";

let projectId = "";
let sandbox: PixeSandbox;
let spec: AppSpec;
let knownGoodId: string | null = null;

const log = async (label: string, detail?: string) => {
  console.log(`[e2e] ${label}${detail ? ` - ${detail}` : ""}`);
};

const table = (checks: CheckResult[]) =>
  checks
    .map((c) => {
      const row = `${c.status.padEnd(7)} ${c.severity.padEnd(8)} ${c.id.padEnd(40)} ${c.message.slice(0, 110)}`;
      // The evidence of anything that did not pass, so a failure is readable from the log.
      const evidence =
        c.status === "failed" || c.status === "error"
          ? (c.evidence ?? [])
              .map((e) => e.text.slice(-800))
              .join("\n")
              .split("\n")
              .map((l) => `      | ${l}`)
              .join("\n")
          : "";
      return evidence ? `${row}\n${evidence}` : row;
    })
    .join("\n");

const show = (title: string, report: VerificationReport) => {
  console.log(`\n=== ${title}: ${report.outcome} (${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.error} error, ${report.summary.skipped} skipped)\n${table(report.checks)}\n`);
};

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

const quick = async () => runVerification(await target(), { mode: "quick" });
const byId = (r: VerificationReport, id: string) => r.checks.find((c) => c.id === id);

describe("full-stack app: generate, verify, break, repair, roll back, restore, export", () => {
  beforeAll(async () => {
    const project = await prisma.project.create({
      data: { name: "Customer Desk", userId: USER, mode: "website", generation: 1, messages: { create: { role: "USER", type: "RESULT", content: PROMPT } } },
    });
    projectId = project.id;
    spec = deriveAppSpec(PROMPT, "Customer Desk")!;
    expect(spec.auth.required).toBe(true);
    await prisma.project.update({ where: { id: projectId }, data: { appSpec: JSON.stringify(spec) } });

    await log("creating the sandbox", projectId);
    sandbox = await createSandbox(projectId);
    const backend = await buildBackend({ projectId, sandbox, spec, mode: "full", log });
    expect(backend.databaseReady, backend.setupOutput).toBe(true);
    await setSandboxOwner(projectId);
    await log("backend written", `${backend.written.length} files at ${getSandboxUrl(sandbox)}`);
  });

  afterAll(async () => {
    if (projectId) await stopPreviewServer(projectId).catch(() => {});
  });

  it("verifies the generated app in full: build, pages, browser, accessibility and acceptance tests", async () => {
    const { report, checkpointId } = await runQualityPipeline({
      projectId,
      trigger: "build",
      generation: 1,
      sandbox,
      makeTarget: target,
      repair: false,
      appSpec: spec,
      log,
    });
    show("full verification of the generated app", report);
    knownGoodId = checkpointId;

    for (const id of [
      "typescript",
      "build",
      "route:/",
      "acceptance:auth:protected",
      "acceptance:auth:register",
      "acceptance:customers:create",
      "acceptance:customers:persist",
      "acceptance:customers:update",
      "acceptance:customers:isolation",
      "acceptance:customers:validation",
      "acceptance:customers:delete",
    ]) {
      expect(byId(report, id)?.status, `${id}: ${byId(report, id)?.message}`).toBe("passed");
    }
    expect(["verified", "verified_with_warnings"]).toContain(report.outcome);
    const row = await prisma.qualityRun.findFirst({ where: { projectId }, orderBy: { startedAt: "desc" } });
    expect(row?.status).toBe("completed");
    expect(row?.outcome).toBe(report.outcome);
  });

  it("detects a lost stylesheet and repairs it with a known fix, no model involved", async () => {
    const layout = await sandbox.files.read("app/layout.tsx");
    await sandbox.files.write("app/layout.tsx", layout.replace('import "./globals.css";\n', ""));
    const broken = await quick();
    expect(byId(broken, "stylesheet-import")?.status).toBe("failed");
    expect(broken.findings.map((f) => f.class)).toContain("stylesheet");

    const result = await runRepairLoop(broken, {
      projectId,
      generation: 1,
      sandbox,
      verify: async (mode, only) => runVerification(await target(), { mode, only }),
      qualityRunId: null,
      appSpec: spec,
      log,
    });
    console.log("[e2e] deterministic repair:", JSON.stringify(result.attempts));
    expect(result.attempts[0]).toMatchObject({ strategy: "deterministic", outcome: "applied" });
    expect(await sandbox.files.read("app/layout.tsx")).toContain('import "./globals.css"');
    expect(agentGatePassed(result.report)).toBe(true);
  });

  it("detects a broken import, and rolls back a repair that makes things worse", async () => {
    const formPath = "app/customers/customers-form.tsx";
    const pagePath = "app/customers/page.tsx";
    const form = await sandbox.files.read(formPath);
    await sandbox.files.write(formPath, form.replace('from "@/components/ui/label"', 'from "@/components/ui/labels"'));

    const broken = await quick();
    show("after breaking an import", broken);
    expect(byId(broken, "typescript")?.status).toBe("failed");
    expect(broken.findings.some((f) => f.class === "invalid-import" && f.file === formPath)).toBe(true);
    console.log("[e2e] what the agent would be told:\n" + formatForAgent(broken).slice(0, 1200));

    const pageBefore = await sandbox.files.read(pagePath);
    const result = await runRepairLoop(broken, {
      projectId,
      generation: 1,
      sandbox,
      verify: async (mode, only) => runVerification(await target(), { mode, only }),
      qualityRunId: null,
      appSpec: spec,
      log,
      budget: { maxAttempts: 1 },
      // A "repair" that breaks a page that was fine.
      agentRepair: async () => {
        await sandbox.files.write(pagePath, "export default function Broken() { return <div>{undefinedThing}</div> }\n");
        return {};
      },
    });
    console.log("[e2e] bad repair:", JSON.stringify(result.attempts));
    expect(result.attempts[0].outcome).toBe("reverted");
    expect(await sandbox.files.read(pagePath)).toBe(pageBefore);
    // The rollback touched only what the attempt touched: the original bug is still there to fix.
    expect(await sandbox.files.read(formPath)).toContain("@/components/ui/labels");
  });

  it.skipIf(!AGENT)("repairs the broken import with the repair agent (E2E_AGENT=1, uses the saved provider)", async () => {
    // The provider the user saved in Pixe's own database - read-only, the key is never logged.
    const { PrismaClient } = await import("@/generated/client");
    const real = new PrismaClient({ datasourceUrl: `file:${path.join(process.cwd(), "prisma", "dev.db").split(path.sep).join("/")}` });
    const settings = await real.settings.findFirst();
    await real.$disconnect();
    const config = resolveProviderConfig(settings, process.env);
    await log("agent repair using", `${config.provider} ${config.codingModel}`);

    const verifyForAgent = async () => {
      const r = await quick();
      return { passed: agentGatePassed(r), report: formatForAgent(r) };
    };
    const broken = await quick();
    const result = await runRepairLoop(broken, {
      projectId,
      generation: 1,
      sandbox,
      verify: async (mode, only) => runVerification(await target(), { mode, only }),
      qualityRunId: null,
      appSpec: spec,
      log,
      budget: { maxAttempts: 2, agentMaxIter: 8 },
      agentRepair: makeAgentRepairer({
        projectId,
        sandboxId: sandbox.sandboxId,
        model: makeModelFactory(config),
        codingModel: config.codingModel,
        maxIter: 8,
        verify: verifyForAgent,
        logActivity: async (_p, label, detail) => log(label, detail),
      }),
    });
    console.log("[e2e] agent repair:", JSON.stringify(result.attempts), "stop:", result.stopReason);
    expect(result.attempts.length).toBeGreaterThan(0);
    // Whatever the model did, the workspace is never left worse than it found it.
    const after = await quick();
    expect(after.summary.blocking).toBeLessThanOrEqual(broken.summary.blocking);
  });

  it("restores the last verified version, deleting only what Pixe wrote", async () => {
    expect(knownGoodId).toBeTruthy();
    const loaded = await loadCheckpoint(knownGoodId!, projectId);
    const current = await readWorkspaceFiles(sandbox);
    const plan = planRestore({
      target: loaded!.manifest,
      current: manifestOf(current),
      pixeOwned: new Set(Object.keys(await readLiveFiles(projectId))),
    });
    const applied = await applyPlan(sandbox, plan);
    await syncLiveFilesAfterRestore(projectId, applied.written, applied.deleted);
    console.log("[e2e] restore:", JSON.stringify({ written: Object.keys(applied.written), deleted: applied.deleted, kept: plan.kept }));
    expect(await sandbox.files.read("app/customers/customers-form.tsx")).toContain('from "@/components/ui/label"');
    const r = await quick();
    expect(agentGatePassed(r), formatForAgent(r)).toBe(true);
  });

  it("exports a project that installs, builds, starts and passes its own tests without Pixe", async () => {
    // Re-verify the restored state, so the archive carries a current verification.
    const { report } = await runQualityPipeline({ projectId, trigger: "manual", generation: 1, sandbox, makeTarget: target, repair: false, appSpec: spec, log });
    show("verification before export", report);
    const gate = await exportGate(projectId);
    const dirs = localSandboxDirs(projectId)!;
    const files = await collectProjectFiles({
      name: "Customer Desk",
      files: await readLiveFiles(projectId),
      templateDir: dirs.template,
      workspaceDir: dirs.workspace,
      ownsWorkspace: true,
      credits: [],
      verification: archiveVerification(gate),
    });
    const { checks, dir } = await verifyExport({ projectId, files, appSpec: spec, log, keep: process.env.E2E_KEEP === "1" });
    console.log(`\n=== export check (${dir})\n${table(checks)}\n`);
    for (const id of ["export:contents", "export:install", "export:database", "export:build", "export:start", "export:routes", "export:tests"]) {
      expect(checks.find((c) => c.id === id)?.status, `${id}: ${checks.find((c) => c.id === id)?.message}`).toBe("passed");
    }
    for (const c of checks.filter((c) => c.id.startsWith("export:acceptance:"))) {
      expect(c.status, `${c.id}: ${c.message}`).toBe("passed");
    }
  });
});

afterAll(async () => {
  if (process.env.E2E_KEEP === "1" || !projectId) return;
  const dirs = localSandboxDirs(projectId);
  if (!dirs) return;
  // The workspace's node_modules is a junction to the shared template: unlink it first.
  await fs.unlink(path.join(dirs.workspace, "node_modules")).catch(() => {});
  // Retried: on Windows a server that was just stopped can hold files for a moment.
  await fs
    .rm(dirs.workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 1_000 })
    .catch((e) => console.warn(`[e2e] could not remove ${dirs.workspace}: ${(e as Error).message}`));
});
