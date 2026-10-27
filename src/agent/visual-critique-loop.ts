import { createAgent, type Tool } from "@inngest/agent-kit";

import { runAgentToCompletion } from "./agent-loop";

import type { ResolvedProviderConfig } from "@/lib/providers";
import { detectCliches } from "@/lib/taste/anti-cliche";
import type { CritiqueIssue } from "@/lib/visual-critique/vision-client";
import { critiqueScreenshot } from "@/lib/visual-critique/vision-client";
import { resolveVisionModelDetailed } from "@/lib/model-capabilities";
import { captureScreenshot } from "@/lib/visual-critique/screenshot";

/**
 * The standalone refinement agent's own state shape. Deliberately minimal and
 * local to this file rather than importing run-website-task.ts's private
 * AgentState - the shared tools (createOrUpdateFilesTool, verifyAppTool) are
 * typed generically as Tool.Any, which erases their state type parameter, so
 * any state shape with the fields they actually touch at runtime works.
 */
interface RefinementState {
  files: Record<string, string>;
  buildPassed?: boolean;
}

export interface VisualCritiqueLoopArgs {
  sandboxUrl: string;
  files: Record<string, string>;
  designBrief: string;
  providerConfig: ResolvedProviderConfig;
  /** makeModelFactory(...) result. */
  model: (modelId: string, temperature?: number, maxTokens?: number) => unknown;
  codingModel: string;
  tools: {
    terminalTool: Tool.Any;
    createOrUpdateFilesTool: Tool.Any;
    readFileTool: Tool.Any;
    verifyAppTool: Tool.Any;
  };
  runVerification: () => Promise<{ passed: boolean; report: string }>;
  logActivity: (label: string, detail?: string) => Promise<void>;
  /**
   * Where to keep what each round saw and said, so the review is inspectable
   * afterwards. Optional: the loop works identically without it, it just
   * leaves no trace beyond the activity log.
   */
  store?: {
    clear: () => Promise<void>;
    record: (round: {
      round: number;
      screenshot: Buffer | null;
      verdict: string;
      issues: CritiqueIssue[];
    }) => Promise<string | null>;
    markOutcome: (id: string, outcome: "approved" | "applied" | "reverted" | "failed") => Promise<void>;
  };
  maxRounds: number;
  refinementMaxIter: number;
  /**
   * Snapshots the workspace before a refinement and puts the touched files
   * back on disk if it breaks the build. Without it, "kept the previous
   * version" was only true of this function's return value: the broken files
   * stayed on disk, and the build's final verification then failed the whole
   * run over a refinement that had already been rejected.
   */
  checkpoint?: {
    take: (label: string) => Promise<unknown>;
    rollback: (token: unknown) => Promise<{ restored: boolean; reason?: string }>;
  };
  /**
   * Checked before each round. The review runs after the result is shown, so
   * a follow-up message has to be able to end it rather than wait it out.
   */
  isCancelled?: () => boolean;
}

export interface VisualCritiqueLoopResult {
  files: Record<string, string>;
  roundsRun: number;
  skippedReason?: string;
}

/**
 * Runs 0-N rounds of screenshot -> vision critique -> targeted refinement.
 *
 * Runs entirely OUTSIDE the main agent-kit Network (like the existing
 * fragmentTitleGenerator/responseGenerator calls in run-website-task.ts), so
 * it costs zero turns from AGENT_MAX_ITER - each round gets its own
 * independent, small maxIter instead.
 *
 * Every failure mode - no vision model, screenshot failure, vision call
 * failure, a refinement round that breaks the build - returns the
 * last-known-good files rather than throwing. The caller treats this as
 * "the build proceeds exactly as if the loop never ran."
 */
export async function runVisualCritiqueLoop(args: VisualCritiqueLoopArgs): Promise<VisualCritiqueLoopResult> {
  /*
   * Asks the provider whether its models can see, rather than guessing from
   * their names. The old name-regex accepted none of OpenRouter's 308
   * image-capable models, so every build on an OpenRouter account skipped
   * this entire loop - see src/lib/model-capabilities.ts.
   */
  const vision = await resolveVisionModelDetailed(args.providerConfig);
  if (!vision.model) {
    // The reason is carried into the activity log, not just a flat "skipping",
    // so a dead review says what would make it run.
    await args.logActivity("Skipped the visual review", vision.reason);
    return { files: args.files, roundsRun: 0, skippedReason: "no-vision-model" };
  }
  const visionModel = vision.model;
  await args.logActivity(
    `Reviewing with ${visionModel}`,
    vision.source === "explicit"
      ? "from your Settings"
      : vision.source === "catalogue"
        ? `${args.providerConfig.provider} reports it accepts images`
        : "matched by name",
  );

  let currentFiles = args.files;
  const maxRounds = Math.max(0, Math.min(3, args.maxRounds));

  // This review replaces the last one's rounds - the useful comparison is
  // between rounds of one review, not across every build in the project's life.
  await args.store?.clear();

  for (let round = 0; round < maxRounds; round++) {
    if (args.isCancelled?.()) return { files: currentFiles, roundsRun: round, skippedReason: "cancelled" };
    await args.logActivity(`Visual review, round ${round + 1}`);

    const screenshot = await captureScreenshot(args.sandboxUrl);
    if (!screenshot) {
      await args.logActivity("Could not capture a screenshot", "skipping visual review");
      return { files: currentFiles, roundsRun: round, skippedReason: "screenshot-failed" };
    }

    const clicheFlags = detectCliches(currentFiles);
    const { critique, error: critiqueError } = await critiqueScreenshot({
      imageBase64: screenshot.toString("base64"),
      designBrief: args.designBrief,
      clicheFlags,
      config: args.providerConfig,
      visionModel,
    });

    if (!critique) {
      // Recorded even though there is no verdict: the screenshot alone shows
      // what the model was given, which is most of what a failed call needs.
      await args.store?.record({
        round: round + 1,
        screenshot: screenshot,
        verdict: "unreadable",
        issues: [],
      });
      // The actual cause, not a flat "failed" - a 45s timeout, a rate limit
      // and unparseable JSON need different responses from the user.
      await args.logActivity("Visual review call failed", critiqueError);
      return { files: currentFiles, roundsRun: round, skippedReason: "vision-call-failed" };
    }

    // Recorded before the fixes are attempted, so the evidence survives a
    // refinement step that throws.
    const roundId = await args.store?.record({
      round: round + 1,
      screenshot,
      verdict: critique.verdict,
      issues: critique.issues,
    });

    if (critique.verdict === "ship" || critique.issues.length === 0) {
      if (roundId) await args.store?.markOutcome(roundId, "approved");
      await args.logActivity("Design approved by visual review");
      return { files: currentFiles, roundsRun: round + 1 };
    }

    const instruction = [
      "Apply these concrete visual fixes from a screenshot review. Each one",
      "names the exact region and change - make that change and nothing else,",
      "then call verifyApp. When done, reply with exactly <refinement_done>.",
      "",
      // The five most severe, not the first five sorted.
      ...[...critique.issues]
        .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
        .slice(0, 5)
        .map((issue, i) => `${i + 1}. [${issue.severity}] ${issue.description}\n   Fix: ${issue.fix}`),
    ].join("\n");

    await args.logActivity("Applying visual fixes", `${critique.issues.length} issue(s)`);

    const refinementAgent = createAgent<RefinementState>({
      name: "visual-refinement-agent",
      description: "Applies concrete fixes from a screenshot review",
      system:
        "You are a front-end engineer applying specific, pre-identified visual fixes. " +
        "Do not redesign anything beyond what is listed. Use Tailwind classes only.",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      model: args.model(args.codingModel, 0.2) as any,
      tools: [args.tools.terminalTool, args.tools.createOrUpdateFilesTool, args.tools.readFileTool, args.tools.verifyAppTool],
    });


    const token = await args.checkpoint?.take(`Before visual refinement, round ${round + 1}`).catch(() => undefined);
    const putBack = async (why: string) => {
      if (!args.checkpoint || token === undefined) {
        await args.logActivity(why, "no snapshot was available to restore");
        return;
      }
      const r = await args.checkpoint.rollback(token).catch((e) => ({ restored: false, reason: (e as Error)?.message }));
      await args.logActivity(why, r.restored ? "restored the previous files on disk" : `could not restore: ${r.reason ?? "unknown"}`);
    };

    let refined: { state: RefinementState } | undefined;
    try {
      refined = await runAgentToCompletion(refinementAgent, instruction, {
        maxIter: args.refinementMaxIter,
        state: { files: { ...currentFiles }, buildPassed: undefined },
        doneTag: "<refinement_done>",
      });
    } catch (e) {
      if (roundId) await args.store?.markOutcome(roundId, "failed");
      await args.logActivity("Visual refinement failed", (e as Error)?.message);
      // Whatever it wrote before failing is half a change; undo it.
      await putBack("Undoing a partial refinement");
      return { files: currentFiles, roundsRun: round, skippedReason: "refinement-error" };
    }

    const verification = await args.runVerification();
    if (!verification.passed) {
      if (roundId) await args.store?.markOutcome(roundId, "reverted");
      await putBack("Visual refinement broke the build");
      return { files: currentFiles, roundsRun: round, skippedReason: "refinement-broke-build" };
    }

    if (roundId) await args.store?.markOutcome(roundId, "applied");

    // Adopt this round's changes and continue - the network state's files were
    // mutated in place by createOrUpdateFilesTool during the run above.
    currentFiles = refined?.state.files ?? currentFiles;
  }

  return { files: currentFiles, roundsRun: maxRounds };
}

const severityRank = (s: "low" | "medium" | "high") => ({ high: 3, medium: 2, low: 1 })[s];
