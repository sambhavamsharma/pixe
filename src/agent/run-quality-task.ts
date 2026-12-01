import { connectSandbox, getSandboxUrl, IS_LOCAL_SANDBOX, localSandboxDirs, readServerLog, whenServerReady, workspaceIsSeeded } from "@/inngest/sandbox";
import { readStoredSpec } from "@/lib/app-spec/parse";
import prisma from "@/lib/db";
import { archiveVerification, exportGate } from "@/lib/export-gate";
import { verifyExport } from "@/lib/export-check";
import { makeModelFactory } from "@/lib/model";
import { assessRole, localOnlyViolation } from "@/lib/model-policy";
import { collectProjectFiles } from "@/lib/project-archive";
import { resolveProviderConfig } from "@/lib/providers";
import { installProviderThrottle } from "@/lib/provider-throttle";
import { completeQualityRun, failQualityRun, startQualityRun } from "@/lib/quality-store";
import { saveQualityScreenshot } from "@/lib/quality-artifacts";
import { DEFAULT_BUDGET } from "@/lib/repair/policy";
import { clearCancel, isCancelled, markRunActive, markRunFinished, readLiveFiles, runInBackground, withRunContext } from "@/lib/run-context";
import { finishRun, startRun, type RunStatus } from "@/lib/run-records";
import { isPrescriptiveSpec, specRequirements } from "@/lib/spec-detect";
import type { AssetManifestEntry } from "@/lib/taste/types";
import { buildReport } from "@/lib/verification/aggregate";
import { agentGatePassed, formatForAgent, headline } from "@/lib/verification/format";
import { runVerification } from "@/lib/verification/run";
import type { VerifyTarget } from "@/lib/verification/context";

import { runQualityPipeline } from "./quality-pipeline";
import { makeAgentRepairer } from "./repair-agent";
import { settingsForRun } from "@/lib/run-settings";

/**
 * Verification, repair and export checks started from the project page,
 * outside any build.
 *
 * Same pipeline as the end of a build (src/agent/quality-pipeline.ts), the
 * same run bookkeeping as runProjectTask - a persisted run, the run-active
 * flag that stops two operations racing on one workspace, the generation a
 * repair writes under - so a manual repair is exactly as safe as one inside a
 * build.
 */

export type QualityTaskKind = "verify" | "repair" | "export-check";

const log = async (projectId: string, label: string, detail?: string) => {
  await prisma.activityEvent
    .create({ data: { projectId, phase: "verify", label: label.slice(0, 200), detail: detail?.slice(0, 500) ?? null } })
    .catch(() => {});
};

export async function runQualityTask(input: {
  projectId: string;
  kind: QualityTaskKind;
  /**
   * Set when it runs as background work (see verifyInBackground): the
   * run-active flag is then runInBackground's to manage, and a new message
   * or edit stops it through this rather than the cancel flag.
   */
  isStopped?: () => boolean;
}): Promise<void> {
  const { projectId, kind } = input;
  const background = Boolean(input.isStopped);
  const stopped = input.isStopped ?? (() => isCancelled(projectId));
  installProviderThrottle();
  if (!background) {
    clearCancel(projectId);
    markRunActive(projectId);
  }
  const { runId, generation } = await startRun(projectId, kind === "repair" ? "repair" : "verify");
  let status: RunStatus = "completed";
  let error: string | undefined;

  try {
    await withRunContext(projectId, async () => {
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { userId: true, name: true, mode: true, appSpec: true } });
      if (!project || project.mode !== "website") throw new Error("Only website projects have a generated app to verify.");
      if (!IS_LOCAL_SANDBOX) throw new Error("Verifying outside a build needs the local sandbox (SANDBOX_PROVIDER=local).");
      if (!(await workspaceIsSeeded(projectId))) throw new Error("Nothing has been built in this project yet.");

      const appSpec = readStoredSpec(project.appSpec);
      // A fresh feed for a check the user started; a background re-check keeps the build's.
      if (!background) await prisma.activityEvent.deleteMany({ where: { projectId } }).catch(() => {});

      if (kind === "export-check") {
        await runExportCheck(projectId, project.name, appSpec, generation);
        return;
      }

      const settings = await settingsForRun(project.userId);
      const config = resolveProviderConfig(settings, process.env);
      const sandbox = await connectSandbox(`local:${projectId}`, projectId);
      await whenServerReady(projectId);
      const first = await prisma.message.findFirst({ where: { projectId, role: "USER" }, orderBy: { createdAt: "asc" }, select: { content: true } });
      const prescriptive = first && isPrescriptiveSpec(first.content) ? specRequirements(first.content) : null;

      const makeTarget = async (): Promise<VerifyTarget> => ({
        projectId,
        sandbox,
        previewUrl: getSandboxUrl(sandbox),
        files: await readLiveFiles(projectId),
        readServerLog: (n) => readServerLog(projectId, n),
        dirs: localSandboxDirs(projectId),
        prescriptiveSpec: prescriptive,
        appSpec,
        settleMs: prescriptive ? 6000 : 2500,
        saveScreenshot: (png) => saveQualityScreenshot(png),
      });
      const verifyForAgent = async () => {
        const report = await runVerification(await makeTarget(), { mode: "quick" });
        return { passed: agentGatePassed(report), report: formatForAgent(report) };
      };

      /*
       * The repair agent only when it is allowed and able to run: local-only
       * mode never reaches a cloud model, and a model that cannot call tools is
       * not asked. Deterministic repairs run either way.
       */
      let agentRepair: ReturnType<typeof makeAgentRepairer> | undefined;
      if (kind === "repair") {
        const violation = localOnlyViolation(Boolean(settings?.localOnly), config);
        const capability = violation ? null : await assessRole(config, config.codingModel, "tool-calling").catch(() => null);
        if (violation) await log(projectId, "Repair agent unavailable", violation);
        else if (capability && !capability.ok && capability.definitive) await log(projectId, "Repair agent unavailable", `${capability.reason} ${capability.remedy ?? ""}`);
        else {
          agentRepair = makeAgentRepairer({
            projectId,
            sandboxId: sandbox.sandboxId,
            model: makeModelFactory(config),
            codingModel: config.codingModel,
            maxIter: DEFAULT_BUDGET.agentMaxIter,
            verify: verifyForAgent,
            logActivity: (phase, label, detail) => log(projectId, label, detail),
          });
        }
      }

      const result = await runQualityPipeline({
        projectId,
        trigger: kind === "repair" ? "repair" : "manual",
        generation,
        sandbox,
        makeTarget,
        agentRepair,
        repair: kind === "repair",
        appSpec,
        isCancelled: stopped,
        log: (label, detail) => log(projectId, label, detail),
      });
      await log(projectId, `Done - ${headline(result.report)}`);
    }, runId);
  } catch (e) {
    status = "failed";
    error = (e as Error)?.message ?? String(e);
    await log(projectId, "Could not verify", error);
  } finally {
    if (!background) markRunFinished(projectId);
    await finishRun(runId, stopped() && status === "failed" ? "cancelled" : status, error);
  }
}

/**
 * Re-verify after a change that did not come from a build - a text or image
 * edit made on the preview - so download and deploy unlock again without the
 * user having to ask. Runs as claimable background work: the next edit or
 * message stops it and starts over.
 */
export function verifyInBackground(projectId: string): void {
  runInBackground(projectId, async (isStopped) => {
    await settlePreview(projectId, isStopped);
    if (isStopped()) return;
    await runQualityTask({ projectId, kind: "verify", isStopped });
  });
}

/**
 * Lets the dev server finish recompiling what was just written. Checked the
 * moment an edit was saved, the browser loaded a half-rebuilt bundle and the
 * page "threw in the browser: Invalid or unexpected token" - a failure the
 * site does not have, which then locked the download behind it. A request for
 * the page waits for the rebuild; the pause before it lets the file watcher
 * notice the change first.
 */
async function settlePreview(projectId: string, isStopped: () => boolean): Promise<void> {
  if (!IS_LOCAL_SANDBOX) return;
  await new Promise((r) => setTimeout(r, 2500));
  if (isStopped()) return;
  try {
    const sandbox = await connectSandbox(`local:${projectId}`, projectId);
    await whenServerReady(projectId);
    await fetch(getSandboxUrl(sandbox), { signal: AbortSignal.timeout(120_000) }).catch(() => null);
  } catch {
    // Verification reports a server that is not answering; this was only a courtesy wait.
  }
}

async function runExportCheck(projectId: string, name: string, appSpec: ReturnType<typeof readStoredSpec>, generation: number) {
  const qualityRunId = await startQualityRun(projectId, "export", generation);
  const startedAt = new Date();
  try {
    const fragment = await prisma.fragment.findFirst({
      where: { message: { projectId } },
      orderBy: { createdAt: "desc" },
      select: { files: true, assetManifest: true },
    });
    const files = { ...((fragment?.files ?? {}) as Record<string, string>), ...(await readLiveFiles(projectId)) };
    const manifest = Array.isArray(fragment?.assetManifest) ? (fragment.assetManifest as unknown as AssetManifestEntry[]) : [];
    const dirs = localSandboxDirs(projectId);
    const gate = await exportGate(projectId);
    const archive = await collectProjectFiles({
      name,
      files,
      templateDir: dirs?.template ?? null,
      workspaceDir: dirs?.workspace ?? null,
      ownsWorkspace: true,
      credits: manifest.filter((a) => a.attribution && !/^(cc0|pdm)/i.test(a.license ?? "")).map((a) => a.attribution as string),
      verification: archiveVerification(gate),
    });
    const { checks } = await verifyExport({
      projectId,
      files: archive,
      appSpec,
      log: (label, detail) => log(projectId, label, detail),
    });
    const report = buildReport({ runId: qualityRunId ?? "export", projectId, mode: "full", startedAt, checks });
    await completeQualityRun(qualityRunId, report);
    await log(projectId, `Export check: ${headline(report)}`);
  } catch (e) {
    await failQualityRun(qualityRunId, (e as Error)?.message ?? String(e));
    throw e;
  }
}
