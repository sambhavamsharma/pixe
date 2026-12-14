import {
  createAgent,
  createNetwork,
  type Message,
  createState,
} from "@inngest/agent-kit";
import { makeModelFactory, MAX_TOKENS_CAP } from "@/lib/model";
import { getSandbox, lastAssistantTextMessageContent } from "@/inngest/utils";
import {
  createSandbox,
  setSandboxOwner,
  readServerLog,
  getSandboxUrl,
  whenServerReady,
  setBuildActivityProbe,
  localSandboxDirs,
} from "@/inngest/sandbox";
import { RESPONSE_PROMPT, TITLE_PROMPT } from "@/prompt";

/*
 * Let the sandbox see which projects are mid-build before it reaps an idle
 * preview. Wired here rather than imported there: run-context knows nothing
 * about sandboxes, and having the sandbox import it would be circular.
 */
setBuildActivityProbe(isRunActive);
import prisma from "@/lib/db";
import { attachmentNote, stageAttachments } from "@/lib/attachment-assets";
import {
  CONVERSATION_INPUT,
  conversationMessages,
} from "@/lib/conversation";
import {
  clearCancel,
  clearProgress,
  currentRunId,
  isCancelled,
  isRunActive,
  readLiveFiles,
  recordProgress,
  recordSandboxUrl,
  runInBackground,
} from "@/lib/run-context";
import {
  applyPlan,
  createCheckpoint,
  currentGeneration,
  diffManifests,
  manifestOf,
  planRollback,
  readWorkspaceFiles,
  readVersionFiles,
  saveWebsiteVersion,
  syncLiveFilesAfterRestore,
} from "@/lib/checkpoints";
import { recordingSteps } from "@/lib/run-records";
import { assessRole } from "@/lib/model-policy";
import { saveQualityScreenshot } from "@/lib/quality-artifacts";
import { DEFAULT_BUDGET } from "@/lib/repair/policy";
import { runVerification } from "@/lib/verification/run";
import { agentGatePassed, formatForAgent, headline } from "@/lib/verification/format";
import type { VerifyTarget } from "@/lib/verification/context";
import type { CheckResult, VerificationReport } from "@/lib/verification/types";
import type { AppSpec } from "@/lib/app-spec/schema";
import { appendTrace } from "@/lib/call-trace";
import { deriveAppSpec } from "@/lib/app-spec/derive";
import { mergeAppSpec, parseSpecFromText, readStoredSpec, specFingerprint, syncSpecWithCode } from "@/lib/app-spec/parse";
import { backendNote as composeBackendNote } from "@/lib/fullstack/codegen";
import { buildBackend, syncDatabase } from "@/agent/backend-builder";
import { createWebsiteTools } from "@/agent/website-tools";
import { makeAgentRepairer } from "@/agent/repair-agent";
import { runQualityPipeline } from "@/agent/quality-pipeline";
import {
  PROVIDER_INFO,
  resolveProviderConfig,
  type ProviderId,
} from "@/lib/providers";
import { computeDesignDirection } from "@/agent/taste-agent";
import { getComponentSource } from "@/agent/component-source";
import { getComponentMemory } from "@/agent/component-memory-tools";
import { harvestComponents } from "@/lib/component-memory";
import { statusOf } from "@/lib/provider-error";
import {
  clearCritiqueRounds,
  markRoundOutcome,
  recordCritiqueRound,
} from "@/lib/critique-store";
import { runAssetScout } from "@/agent/asset-scout";
import { createCritiqueDesignTool } from "@/agent/taste-tools";
import { settingsForRun } from "@/lib/run-settings";
import {
  codePromptFor,
  composeAssetNote,
  composePicsumFallbackNote,
  designPromptFor,
  planningPromptFor,
  qaPromptFor,
  scaffoldPromptFor,
  specPromptFor,
} from "@/agent/taste-prompt";
import { runVisualCritiqueLoop } from "@/agent/visual-critique-loop";
import { isPrescriptiveSpec, specRequirements } from "@/lib/spec-detect";
import { createRunHarness } from "@/agent/harness";
import { shouldSendBack, pendingItems, type ChecklistItem } from "@/agent/checklist";
import { createAskUserTool, questionsAllowed } from "@/agent/ask-user-tool";
import { lessonsPromptFor } from "@/lib/lessons";
import { formatQuestion } from "@/lib/question-format";
import type { AssetManifestEntry, AssetRole, DesignDirection, DesignSystem, TasteInput } from "@/lib/taste/types";


interface AgentState {
  summary: string;
  files: { [path: string]: string };
  // pipeline progress flags used by the network router
  plan?: string;
  scaffoldDone?: boolean;
  scaffoldTries?: number;
  codingDone?: boolean;
  qaDone?: boolean;
  qaTries?: number;
  designDone?: boolean;
  buildPassed?: boolean;
  // A planner that answers with a tool call produces no text, so the plan
  // never gets set and the router would re-select it until the whole budget
  // is gone - leaving the coder no turns. Bound the attempts.
  planTries: number;
  // Taste Engine: computed once before the network starts (see
  // computeDesignDirection) and injected into every agent's dynamic system
  // prompt for free - see src/agent/taste-prompt.ts. Never mutated by an agent.
  designBrief?: string;
  assetNote?: string;
  /** Set for a full-stack build - see src/lib/fullstack/codegen.ts backendNote. */
  backendNote?: string;
  /** The planner asked the user something; the run ends here (src/agent/ask-user-tool.ts). */
  question?: { text: string; options: string[] } | null;
  /** The build's checklist (src/agent/checklist.ts). */
  checklist?: ChecklistItem[];
  checklistNudges?: number;
}

/** After this many planning attempts, move on regardless. */
const PLAN_ATTEMPT_LIMIT = 2;

/** The same bound for any other phase whose agent may never emit its tag. */
const PHASE_ATTEMPT_LIMIT = 3;

/**
 * How many turns the build engineer gets before the coder is handed it back.
 *
 * Generous, because this is the phase that turns a nearly-working build into a
 * working one, but bounded: a model that cannot fix an error in six turns is
 * not going to fix it in twenty.
 */
const QA_ATTEMPT_LIMIT = 6;

// Model configuration is resolved per run from the user's in-app Settings
// (Settings table), falling back to environment variables and then to each
// provider's defaults — see src/lib/providers.ts.
//
// Ollama, OpenRouter and Foundry Local all speak the OpenAI-compatible API, so
// they share one adapter and differ only by base URL / key / model id.
// Anthropic uses its own native adapter.
//
// Note: the coder and designer lean heavily on tool calling, so a local model
// must support it (e.g. qwen2.5-coder, llama3.1).
// How many agent turns a single run may take before giving up. Each turn is one
// LLM call, so this is the main lever on run duration and on how hard we hit a
// provider's rate limits. Rate-limited (429) turns make no progress, so a high
// cap just grinds — keep it tight and fail fast.
const AGENT_MAX_ITER = Number(process.env.AGENT_MAX_ITER ?? 40);

// The design pass roughly doubles the number of LLM calls. Disable it when you
// want the fastest possible build.
const ENABLE_DESIGN_PASS =
  (process.env.ENABLE_DESIGN_PASS ?? "true") !== "false";

// The planning pass helps strong models and actively harms small ones. Measured
// with llama3.1:8b: the coder writes 6 files when it runs first, and 0 once a
// planner has spoken - the plan in the conversation makes it answer in prose
// instead of calling tools. Disable planning when running a local model.
const ENABLE_PLAN_PASS =
  (process.env.ENABLE_PLAN_PASS ?? "true") !== "false";

// Taste Engine: the deterministic style-blend direction always runs (it's
// pure and can't fail); this only gates the optional one-shot LLM refinement
// on top of it. See src/agent/taste-agent.ts.
const ENABLE_TASTE_ENGINE =
  (process.env.ENABLE_TASTE_ENGINE ?? "true") !== "false";

// The screenshot -> vision-model -> refinement loop. Off entirely skips
// captureScreenshot/critiqueScreenshot - no Playwright launch, no vision call.
const ENABLE_VISUAL_CRITIQUE =
  (process.env.ENABLE_VISUAL_CRITIQUE ?? "true") !== "false";
const VISUAL_CRITIQUE_ROUNDS = Math.max(
  0,
  Math.min(3, Number(process.env.VISUAL_CRITIQUE_ROUNDS ?? 2)),
);
const VISUAL_REFINEMENT_MAX_ITER = Number(process.env.VISUAL_REFINEMENT_MAX_ITER ?? 6);

// The verify-and-repair pass at the end of every build (src/agent/quality-pipeline.ts).
// Off still verifies in full; it only stops the repair attempts.
const ENABLE_REPAIR = (process.env.ENABLE_REPAIR ?? "true") !== "false";


/** Record a step so the UI can show live progress (best effort). */
const logActivity = async (
  projectId: string,
  phase: string,
  label: string,
  detail?: string
) => {
  try {
    const last = await prisma.activityEvent.findFirst({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      select: { phase: true, label: true, detail: true },
    });
    const nextDetail = detail?.slice(0, 500) ?? null;
    if (last && last.phase === phase && last.label === label && last.detail === nextDetail) return;
    await prisma.activityEvent.create({
      data: { projectId, phase, label, detail: nextDetail },
    });
  } catch {
    // ignore
  }
};

/** How long a page's effects and intro animations get to run before it is judged. */
const SETTLE_MS = 2500;
/** A spec's page usually opens with a timed sequence - a preloader, a reveal. */
const SPEC_SETTLE_MS = 6000;

/** The string body of a message, when it has one (a tool call does not). */
const textBody = (message: Message): string | null =>
  "content" in message && typeof message.content === "string"
    ? message.content
    : null;

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * A cheap, non-cryptographic change-detector for TasteInput - only used to
 * decide whether a project's taste profile changed since the cached design
 * direction was computed, never for anything security-sensitive.
 */
function hashTasteInput(input: TasteInput): string {
  const stable = JSON.stringify(input, Object.keys(input).sort());
  let hash = 0;
  for (let i = 0; i < stable.length; i++) {
    hash = (Math.imul(31, hash) + stable.charCodeAt(i)) | 0;
  }
  return hash.toString(36);
}

/**
 * The text of a one-shot agent's reply, or "" when there is none - a reasoning
 * model that spent its whole budget thinking answers with no text message at
 * all, and reading `.type` off that used to throw.
 */
const parseAgentOutput = (value: unknown): string => {
  // agent-kit's output is an array of messages; the first is the reply.
  const output = (Array.isArray(value) ? value[0] : undefined) as { type?: string; content?: unknown } | undefined;

  if (output?.type !== "text") {
    return "";
  }

  if (Array.isArray(output.content)) {
    return output.content.join("");
  } else {
    return String(output.content ?? "");
  }
};


/**
 * WEBSITE mode: build a new Next.js application from scratch in a sandbox
 * and serve it for live preview.
 *
 * Runs outside Inngest for the same reason repository mode does: agent-kit
 * registers each inference as an Inngest step, and under Inngest v4 that
 * replays the function, resetting the network's in-memory state so the loop
 * never converges.
 */
export async function runWebsiteTask(input: {
  projectId: string;
  value: string;
  previewOnly?: boolean;
  operatorJobId?: string;
}) {
  // Stand-in for Inngest's step API: runs each step directly and records it
  // against the run, so an interrupted run says where it stopped.
  const step = recordingSteps();

    // Resolve the provider the project's owner picked in Settings (falling back
    // to env, then provider defaults) so each run uses the current choice.
    //
    // SECURITY: step output is persisted in Inngest's run history and rendered
    // in its dashboard, so the API key must never be returned from a step. We
    // return only non-secret fields here and load the key separately below.
    // Who owns this project - needed for their settings, and for the
    // component memory, which is per user.
    const owner = await step.run("get-owner", async () => {
      const project = await prisma.project.findUnique({
        where: { id: input.projectId },
        select: { userId: true, speed: true },
      });
      const settings = project
        ? await prisma.settings.findUnique({ where: { userId: project.userId }, select: { localOnly: true } })
        : null;
      return { ownerId: project?.userId ?? null, localOnly: Boolean(settings?.localOnly), fast: project?.speed === "fast" };
    });
    const ownerId = owner.ownerId;
    /*
     * Fast mode, chosen per project in the composer. The design pass and the
     * visual review both polish the look, and between them they roughly double
     * a build's model calls; on a free tier of 50 requests a day that is the
     * difference between one build and two. Fast skips the design pass, runs
     * at most one review round, and repairs only what needs no model.
     */
    const fastMode = owner.fast;
    const designPass = ENABLE_DESIGN_PASS && !fastMode && !input.previewOnly;
    const critiqueRounds = fastMode ? Math.min(1, VISUAL_CRITIQUE_ROUNDS) : VISUAL_CRITIQUE_ROUNDS;
    /*
     * Local-only mode: the model provider was already checked before this run
     * started (src/agent/index.ts). The optional online services - component
     * search and photo search - are skipped too, so nothing about the project
     * leaves the machine.
     */
    /*
     * The eval runner turns the same online extras off with an environment
     * flag, so a recorded run can be replayed without component searches or
     * photo downloads that would answer differently the second time.
     */
    const localOnly = owner.localOnly || process.env.PIXE_NO_EXTERNAL_SERVICES === "true";

    const loadConfig = async () => {
      const project = await prisma.project.findUnique({
        where: { id: input.projectId },
        select: { userId: true },
      });

      const settings = project
        ? await settingsForRun(project.userId)
        : null;

      return resolveProviderConfig(settings, process.env);
    };

    const publicConfig = await step.run("get-model-config", async () => {
      const { apiKey: _secret, ...safe } = await loadConfig();
      return safe;
    });

    // Read the secret outside any step so it is never serialized into history.
    const { apiKey } = await loadConfig();

    const model = makeModelFactory({ ...publicConfig, apiKey });
    const { reasoningModel, codingModel, utilityModel } = publicConfig;

    /*
     * Which build prompt to use.
     *
     * The long one is 3294 tokens and is resent on every single turn, so over a
     * twenty-turn build it costs more than everything the agent actually writes.
     * The compact one says the same things in 358.
     *
     * This used to be chosen by whether the provider was local, which was only
     * ever a proxy for "the model is small". The real question is how much room
     * there is: a tight completion budget means a cost- or credit-constrained
     * setup, and there the long prompt is the dominant expense. Local providers
     * still take the compact one regardless, since their context is small.
     */
    const isLocalProvider =
      PROVIDER_INFO[publicConfig.provider as ProviderId]?.local ?? false;
    const tightBudget = MAX_TOKENS_CAP <= 4096;
    const useCompactPrompt = isLocalProvider || tightBudget;

    // Real component search: 21st.dev (config-gated on TWENTYFIRST_API_KEY,
    // three explicitly scoped tools rather than its whole MCP server - see
    // src/agent/component-source.ts for why) plus Componentry (no key needed,
    // always on). The prompt text is built to match exactly which tools are
    // actually attached, so a key-less setup never gets instructions for a
    // search21st* tool that isn't in its tool list.
    /*
     * Spec mode (src/lib/spec-detect.ts): the request is a specification to
     * implement exactly, so the passes that exist to change what was asked for
     * - the taste brief, the scaffolded header and footer, the design pass, the
     * visual critique, component-library substitutions - are left out, and the
     * build is checked against the spec itself. Judged on the project's first
     * request as well as this one, so a follow-up such as "the portal doesn't
     * tilt" on a spec-built site stays in spec mode.
     */
    const spec = await step.run("detect-spec-mode", async () => {
      const first = await prisma.message.findFirst({
        where: { projectId: input.projectId, role: "USER" },
        orderBy: { createdAt: "asc" },
        select: { content: true },
      });
      const source = isPrescriptiveSpec(input.value)
        ? input.value
        : first && isPrescriptiveSpec(first.content)
          ? first.content
          : null;
      return source ? { requirements: specRequirements(source) } : null;
    });
    const specMode = spec !== null;

    /*
     * The application spec for a full-stack build; null for a site of pages.
     *
     * Stored once decided, so every follow-up builds on the same data model.
     * Decided from the request by rule when there is none (src/lib/app-spec/
     * derive.ts) - the planner may refine it below, but a full-stack build
     * never depends on a small model producing valid JSON.
     */
    let appSpec: AppSpec | null = specMode
      ? null
      : await step.run("resolve-app-spec", async () => {
          const project = await prisma.project.findUnique({
            where: { id: input.projectId },
            select: { appSpec: true, name: true },
          });
          const stored = readStoredSpec(project?.appSpec);
          if (stored) return stored;
          const first = await prisma.message.findFirst({
            where: { projectId: input.projectId, role: "USER" },
            orderBy: { createdAt: "asc" },
            select: { content: true },
          });
          const derived =
            deriveAppSpec(first?.content ?? input.value, project?.name ?? "App") ??
            deriveAppSpec(input.value, project?.name ?? "App");
          if (derived) {
            await prisma.project.update({
              where: { id: input.projectId },
              data: { appSpec: JSON.stringify(derived) },
            });
          }
          return derived;
        });
    const saveAppSpec = async (next: AppSpec) => {
      appSpec = next;
      await prisma.project
        .update({ where: { id: input.projectId }, data: { appSpec: JSON.stringify(next) } })
        .catch((e) => console.warn("[website] could not save the app spec:", (e as Error)?.message));
    };

    const { tools: componentSourceTools, prompt: componentSourcePrompt } = specMode || localOnly
      ? { tools: [], prompt: "" }
      : getComponentSource();

    /*
     * Components this account built before. Absent in spec mode (a spec has
     * already decided every component) and absent when the memory is empty,
     * so a first-ever build is not offered a tool that can only answer
     * "nothing found".
     */
    /*
     * The components the site was started from, for its first build only: once
     * a result exists the site is built around them already, and pasting their
     * source into every follow-up would spend the prompt on what is on disk.
     */
    const starterIds = await (async () => {
      if (specMode) return [] as string[];
      const row = await prisma.project.findUnique({
        where: { id: input.projectId },
        select: { starterComponentIds: true },
      });
      if (!row?.starterComponentIds) return [] as string[];
      const built = await prisma.message.count({
        where: { projectId: input.projectId, role: "ASSISTANT", type: "RESULT" },
      });
      if (built > 0) return [] as string[];
      try {
        const ids = JSON.parse(row.starterComponentIds) as unknown;
        return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
      } catch {
        return [] as string[];
      }
    })();

    const { tools: componentMemoryTools, prompt: componentMemoryPrompt } = specMode
      ? { tools: [], prompt: "" }
      : await getComponentMemory(ownerId, starterIds);

    await step.run("start-activity", async () => {
      await prisma.activityEvent.deleteMany({ where: { projectId: input.projectId } });
      await logActivity(input.projectId, "setup", "Preparing the sandbox");
      if (specMode) {
        await logActivity(
          input.projectId,
          "setup",
          "Following your spec exactly",
          "no design brief, scaffold, design pass or component swaps",
        );
      }
      return true;
    });

    const sandboxId = await step.run("get-sandbox-id", async () => {
      const sandbox = await createSandbox(input.projectId);
      // Recorded now rather than at the end of the run: the sandbox is already
      // serving, and it hot-reloads as files land, so the Preview tab can show
      // the site being built instead of staying blank until everything is done.
      await recordSandboxUrl(input.projectId, getSandboxUrl(sandbox));
      // This project's own workspace now holds a build, so a later visit
      // knows its preview is live rather than needing to be re-seeded.
      await setSandboxOwner(input.projectId);
      await logActivity(input.projectId, "setup", "Sandbox ready");
      return sandbox.sandboxId;
    });

    const previousMessages = await step.run("get-previous-messages", async () => {
      const formattedMessages: Message[] = [];

      const messages = await prisma.message.findMany({
        where: {
          projectId: input.projectId,
        },
        orderBy: {
          createdAt: "desc",
        },
        take: 5,
      });

      for (const message of messages) {
        formattedMessages.push({
          type: "text",
          role: message.role === "ASSISTANT" ? "assistant" : "user",
          content: message.content
        });
      }

      return formattedMessages.reverse();
    });

    /*
     * Work the last run left behind, put back where the agent expects it.
     *
     * This used to seed the agent's memory only, on the assumption that the
     * sandbox still held the files. It does not: creating a sandbox resets
     * app/ to the template, so by this point the previous run's work is gone
     * from disk. The agent was then told page.tsx "already exists", skipped
     * writing it, and finished - and the build failed with "app/page.tsx is
     * still the default starter page", naming a file the Files tab was showing
     * at that very moment.
     *
     * Writing them back first makes the claim true, which is the point of
     * resuming at all: a run interrupted by a rate limit carries on from where
     * it stopped instead of rebuilding from nothing.
     */
    const carriedFiles = await step.run("carry-previous-files", async () => {
      const saved = await readLiveFiles(input.projectId);
      if (!Object.keys(saved).length) return saved;

      const sandbox = await getSandbox(sandboxId);
      const restored: Record<string, string> = {};
      for (const [file, content] of Object.entries(saved)) {
        try {
          await sandbox.files.write(file, content);
          restored[file] = content;
        } catch (e) {
          // Only claim the ones that really made it back.
          console.warn(
            `[website] could not restore ${file}:`,
            (e as Error)?.message,
          );
        }
      }
      return restored;
    });
    const carriedPaths = Object.keys(carriedFiles);

    /*
     * A follow-up, not a fresh build.
     *
     * Asking to swap one image was replanning the site and then running the
     * design pass over all of it - minutes of work, and a rewrite of files
     * nobody asked about. If a build already finished here, the job is to
     * change the thing that was asked for and nothing else.
     */
    const hasFinishedBuild = await step.run("check-previous-build", async () => {
      // A partial result (one that ran out of turns) is not a finished site: Continue
      // carries on building it, rather than treating the request as a small change.
      const count = await prisma.fragment.count({
        where: { message: { projectId: input.projectId, type: "RESULT" } },
      });
      return count > 0;
    });
    const isFollowUp = hasFinishedBuild && carriedPaths.length > 0;

    /*
     * Attached images, copied into the site and referred to by the path they
     * land at. Previous messages are rewritten too, so an image attached
     * earlier in the conversation still resolves.
     */
    const { value: promptValue, previousMessages: rewrittenMessages, note } =
      await step.run("stage-attachments", async () => {
        const sandbox = await getSandbox(sandboxId);
        const texts = [
          input.value,
          ...previousMessages.map((m) => textBody(m) ?? ""),
        ];
        const { texts: out, staged } = await stageAttachments(sandbox, texts);
        if (staged.length) {
          await logActivity(
            input.projectId,
            "setup",
            "Saved attachments",
            staged.length === 1 ? "1 image" : `${staged.length} images`,
          );
        }
        return {
          value: out[0],
          previousMessages: previousMessages.map((m, i) =>
            textBody(m) === null ? m : { ...m, content: out[i + 1] },
          ),
          note: attachmentNote(staged),
        };
      });

    if (carriedPaths.length) {
      await logActivity(
        input.projectId,
        "setup",
        "Resuming",
        `${carriedPaths.length} file${carriedPaths.length === 1 ? "" : "s"} already written`,
      );
    }

    /*
     * The site as it stood before this request touched it - what Undo on the
     * reply puts back (projects.undo). Taken after the previous build's files
     * are carried in and before any agent writes. Best effort: a project with
     * no snapshot simply has no Undo for this change.
     */
    await step.run("checkpoint-before-run", async () => {
      try {
        const snapshot = await readVersionFiles(await getSandbox(sandboxId));
        await createCheckpoint({
          projectId: input.projectId,
          kind: "pre-run",
          label: `Before: ${promptValue.replace(/\s+/g, " ").slice(0, 120)}`,
          files: snapshot.files,
          version: { assets: snapshot.assets },
          generation: await currentGeneration(input.projectId),
        });
      } catch (e) {
        console.warn("[website] could not checkpoint before the run:", (e as Error)?.message);
      }
      return true;
    });

    /*
     * Taste Engine: resolve the Design Direction once per project, cache it,
     * and only recompute when the taste profile actually changed (editing it
     * from the project header re-triggers this on the next message via
     * tasteChanged). The deterministic style blend always succeeds; the
     * optional LLM refinement on top of it can fail freely - see
     * computeDesignDirection in src/agent/taste-agent.ts.
     */
    const {
      tasteChanged,
      designBrief,
      assetNote,
      scoutPlan,
      styleKey: designStyleKey,
    } = await step.run(
      "resolve-taste",
      async () => {
        // A spec already decided every visual question, and names its own assets.
        if (specMode) {
          return {
            tasteChanged: false,
            designBrief: "",
            assetNote: "",
            scoutPlan: null as { assetPlan: AssetRole[]; seedWords: string[] } | null,
            styleKey: null as string | null,
          };
        }

        const project = await prisma.project.findUnique({
          where: { id: input.projectId },
          select: { tasteInput: true, designDirection: true, designDirectionHash: true },
        });
        const taste = parseJsonSafe<TasteInput>(project?.tasteInput) ?? {};
        const hash = hashTasteInput(taste);
        const changed = project?.designDirectionHash != null && project.designDirectionHash !== hash;

        const cachedRaw =
          isFollowUp && !changed
            ? parseJsonSafe<{ direction: unknown; system: unknown; brief: string; assetPlan: unknown; seedWords: string[] }>(
                project?.designDirection,
              )
            : null;

        const computed = cachedRaw
          ? null
          : await computeDesignDirection({
              prompt: promptValue,
              tasteInput: taste,
              model,
              reasoningModel,
              enableLLM: ENABLE_TASTE_ENGINE,
              onFallback: (reason) =>
                logActivity(input.projectId, "taste", "Using default design direction", reason),
            });

        const direction = computed?.direction ?? (cachedRaw?.direction as DesignDirection);
        const system = computed?.system ?? (cachedRaw?.system as DesignSystem);
        const brief = computed?.brief ?? cachedRaw?.brief ?? "";
        const assetPlan = computed?.assetPlan ?? (cachedRaw?.assetPlan as AssetRole[]) ?? [];
        const seedWords = computed?.seedWords ?? cachedRaw?.seedWords ?? [];

        if (computed) {
          await prisma.project.update({
            where: { id: input.projectId },
            data: {
              designDirection: JSON.stringify({ direction, system, brief, assetPlan, seedWords }),
              designDirectionHash: hash,
            },
          });
          await logActivity(input.projectId, "taste", "Design direction set", direction.narrative.slice(0, 120));
        }

        return {
          tasteChanged: changed,
          designBrief: brief,
          // Placeholder photos until the scout below has real ones.
          assetNote: composePicsumFallbackNote(seedWords),
          // The Asset Scout is skipped on an ordinary follow-up with no taste
          // change, since the images already in the sandbox are still correct.
          scoutPlan: (!isFollowUp || changed) && !localOnly ? { assetPlan, seedWords } : null,
          // The dominant style, recorded on anything this build keeps, so a
          // later search can tell a cinematic card from an editorial one.
          styleKey: direction?.styleBlend?.[0]?.key ?? null,
        };
      },
    );

    /*
     * Asset Scout: real photographs for the roles in the asset plan. It never
     * blocks the build, and it no longer holds it up either: it downloads
     * while the backend is generated and the planner thinks, and the router
     * waits for it only before handing over to the first agent that writes
     * pages - the one that needs to know which photos exist.
     */
    const scouting: Promise<{ note: string; manifest: AssetManifestEntry[] } | null> = scoutPlan
      ? (async () => {
          const sandbox = await getSandbox(sandboxId);
          const scouted = await runAssetScout({
            sandbox,
            assetPlan: scoutPlan.assetPlan,
            prompt: promptValue,
            namespace: input.projectId.slice(0, 8),
          });
          if (scouted.manifest.length) {
            await logActivity(input.projectId, "taste", "Downloaded real photography", `${scouted.manifest.length} image(s)`);
          }
          return { note: composeAssetNote(scouted.manifest, scoutPlan.seedWords), manifest: scouted.manifest };
        })().catch((e) => {
          console.warn("[asset-scout] failed:", (e as Error)?.message);
          return null;
        })
      : Promise.resolve(null);
    let scoutApplied = false;
    const applyScoutedAssets = async (data: AgentState) => {
      if (scoutApplied) return;
      scoutApplied = true;
      const scouted = await scouting;
      if (scouted) data.assetNote = scouted.note;
    };

    /*
     * The backend, generated before any agent writes a page: the database, the
     * validated API and working CRUD pages, so the agents design around a real
     * data layer instead of improvising one from mock arrays. On a follow-up it
     * is only regenerated if the data model changed.
     */
    let schemaAtGeneration: string | null = carriedFiles["prisma/schema.prisma"] ?? null;
    const regenerateBackend = async (mode: "full" | "data-layer") => {
      if (appSpec?.kind !== "fullstack") return;
      const sandbox = await getSandbox(sandboxId);
      await buildBackend({
        projectId: input.projectId,
        sandbox,
        spec: appSpec,
        mode,
        log: (label, detail) => logActivity(input.projectId, "setup", label, detail),
      });
      schemaAtGeneration = (await readLiveFiles(input.projectId))["prisma/schema.prisma"] ?? null;
    };
    if (appSpec?.kind === "fullstack" && !schemaAtGeneration) {
      await step.run("generate-backend", () => regenerateBackend(isFollowUp ? "data-layer" : "full"));
    }

    /*
     * What the agent reads before it starts: the conversation so far, then a
     * note about anything already in the sandbox, then the request itself.
     *
     * The request goes last - see conversation.ts. Passing it to run() puts it
     * ahead of all of this, and a follow-up is then read as though it came
     * before the conversation it follows.
     */
    const sandboxNote = carriedPaths.length
      ? [
          isFollowUp
            ? "This site is already built and working. The user is asking for "
              + "a CHANGE, not a rebuild. Read the file that needs it with "
              + "readFile, rewrite only that file, and leave everything else "
              + "exactly as it is. Do not replan the site, do not restyle "
              + "pages you were not asked about. These files exist:"
            : "A previous run was interrupted. These files have been restored "
              + "to the sandbox and do not need rewriting unless they are "
              + "wrong:",
          ...carriedPaths.map((f) => `- ${f}`),
          isFollowUp
            ? "Make the smallest change that does what was asked, then call "
              + "verifyApp."
            : "Read one with readFile before changing it, and carry on from there.",
          note,
        ]
          .filter(Boolean)
          .join("\n")
      : note;

    const priorMessages: Message[] = sandboxNote
      ? [
          ...rewrittenMessages,
          { type: "text", role: "assistant", content: sandboxNote } as Message,
        ]
      : rewrittenMessages;

    const state = createState<AgentState>(
      {
        summary: "",
        files: carriedFiles,
        planTries: 0,
        designBrief,
        assetNote,
        backendNote: appSpec?.kind === "fullstack" ? composeBackendNote(appSpec) : undefined,
      },
      { messages: conversationMessages(priorMessages, promptValue) }
    );

    // --- Verification and the shared tools -----------------------------------

    /*
     * The generation this run writes under. Bumped when the run started
     * (src/lib/run-records.ts); a repair rollback refuses to write once a
     * newer run has taken the workspace over.
     */
    const generation = await currentGeneration(input.projectId);

    /** What verification looks at, rebuilt each time so it sees the newest files. */
    const verificationTarget = async (): Promise<VerifyTarget> => {
      // Every check talks to the preview server, which is started in the background.
      await whenServerReady(input.projectId);
      const sandbox = await getSandbox(sandboxId);
      return {
        projectId: input.projectId,
        sandbox,
        previewUrl: getSandboxUrl(sandbox),
        files: await readLiveFiles(input.projectId),
        readServerLog: (maxChars) => readServerLog(input.projectId, maxChars),
        dirs: localSandboxDirs(input.projectId),
        prescriptiveSpec: spec?.requirements ?? null,
        appSpec,
        settleMs: specMode ? SPEC_SETTLE_MS : SETTLE_MS,
        saveScreenshot: (png) => saveQualityScreenshot(png),
      };
    };

    /*
     * Verification as the build agents see it: the quick suite - the page
     * invariants, the compiler, local imports, every route over HTTP and in a
     * real browser - turned into the prose verifyApp has always returned. The
     * gate opens when nothing blocking actually failed; a check that could not
     * run (no browser) is reported to the agent as not its problem rather than
     * left to burn its turns.
     */
    const verifyForAgent = async (): Promise<{ passed: boolean; report: string }> => {
      const report = await runVerification(await verificationTarget(), { mode: "quick" });
      return { passed: agentGatePassed(report), report: formatForAgent(report) };
    };

    const { terminalTool, createOrUpdateFilesTool, readFileTool, verifyAppTool } =
      createWebsiteTools<AgentState>({
        projectId: input.projectId,
        sandboxId,
        logActivity: (phase, label, detail) => logActivity(input.projectId, phase, label, detail),
        verify: verifyForAgent,
      });
    const terminalTools = input.previewOnly ? [] : [terminalTool];

    // The one Taste Engine retrieval function wired as a real tool - see
    // src/agent/taste-tools.ts for why only this one, not all 8.
    const critiqueDesignTool = createCritiqueDesignTool<AgentState>();

    /*
     * The run's harness (src/agent/harness.ts): every tool through one
     * pipeline - traced, oversized results cut to head and tail, a reminder on
     * a repeated call - and every turn's history fitted to the model's
     * context window. Lessons from earlier runs with this model are added to
     * every agent's system prompt.
     */
    const lessonsText = ownerId
      ? await lessonsPromptFor({ userId: ownerId, model: codingModel, projectId: input.projectId })
      : "";
    const harness = createRunHarness({
      projectId: input.projectId,
      extraSystem: () => lessonsText,
      // The coder and the QA agent take turns on the same files, so they share
      // their history; every other phase sees the others' reports only.
      phaseGroups: [["code-agent", "qa-agent"]],
      // The planner writes the checklist, the coder keeps it.
      checklist: { keepers: ["planning-agent", "code-agent"], planners: ["planning-agent"] },
    });

    /*
     * Fewer tools per phase. Every tool schema is resent on every turn, and
     * small models choose worse from a longer list (statewright took local
     * models from 2/10 to 10/10 on a SWE-bench subset by shrinking the tool
     * space alone). A call to a tool the step does not offer is dropped with a
     * note by the throttle instead of ending the run (src/lib/tool-json.ts),
     * which is what used to make every agent carry the tools of every other.
     *
     * Component search (21st.dev, Componentry) is for writing pages: the
     * scaffold writes a header and footer and the designer restyles, so
     * neither gets it - and a small model gets none, its context is better
     * spent on the request.
     */
    const pageComponentTools = useCompactPrompt ? [] : componentSourceTools;
    const pageComponentPrompt = useCompactPrompt ? "" : componentSourcePrompt;
    // One question per run, from the planner of a build someone can answer.
    const askUserTools = questionsAllowed() && !fastMode && !specMode ? [createAskUserTool<AgentState>()] : [];

    // --- Agents --------------------------------------------------------------

    // 1) Planner: turns the request into a concrete, buildable plan. No tools.
    const planningAgent = createAgent<AgentState>({
      name: "planning-agent",
      description: "Plans the app before any code is written",
      system: ({ network }) => planningPromptFor(network?.state.data),
      model: model(reasoningModel, 0.3),
      // readFile to look at what is there; askUser for a decision only the
      // user can make. terminal used to be here only so a reused call from an
      // earlier phase would not end the run - the throttle now drops such a
      // call with a note instead.
      tools: [readFileTool, ...askUserTools],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.planTries = (d.planTries ?? 0) + 1;
            if (text) d.plan = text;
          }
          /*
           * The planner may describe the app's data as an <app_spec>. A valid
           * one refines the spec (merged, so nothing already decided is lost)
           * and the data layer is regenerated before the scaffold starts; an
           * invalid one is logged and ignored.
           */
          if (text && !specMode) {
            const { spec: planned, errors } = parseSpecFromText(text);
            if (errors.length) {
              await logActivity(input.projectId, "plan", "Ignored the planner's app spec", errors.slice(0, 3).join("; "));
            } else if (planned?.kind === "fullstack") {
              const next = appSpec ? mergeAppSpec(appSpec, planned) : planned;
              if (!appSpec || specFingerprint(next) !== specFingerprint(appSpec)) {
                await saveAppSpec(next);
                await regenerateBackend(isFollowUp ? "data-layer" : "full");
                if (network) network.state.data.backendNote = composeBackendNote(next);
                await logActivity(input.projectId, "plan", "App spec set by the planner", next.entities.map((e) => e.name).join(", "));
              }
            }
          }
          return result;
        },
      },
    });

    /*
     * 2) Scaffolder: the shared shell, and only that.
     *
     * Header, footer and layout are the dependency root of every page, and
     * writing them in the same breath as the content is what produced pages
     * importing files that were never created. Building the frame first means
     * the page agent inherits something that already compiles, and the palette
     * and type scale are decided once instead of drifting per page.
     *
     * No verifyApp here on purpose: at this point app/page.tsx is still the
     * starter page, so verification would fail by design and send it chasing
     * something that is not its job.
     */
    const scaffoldAgent = createAgent<AgentState>({
      name: "scaffold-agent",
      description: "Builds the shared header, footer and layout",
      system: ({ network }) =>
        scaffoldPromptFor(network?.state.data) + componentMemoryPrompt,
      model: model(codingModel, 0.2),
      tools: [createOrUpdateFilesTool, readFileTool, ...componentMemoryTools],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.scaffoldTries = (d.scaffoldTries ?? 0) + 1;
            if (text && text.includes("<scaffold_ready>")) d.scaffoldDone = true;
          }
          return result;
        },
      },
    });

    // 3) Coder: implements the plan and self-verifies via verifyApp.
    const codeAgent = createAgent<AgentState>({
      name: "code-agent",
      description: "An expert coding agent",
      system: ({ network }) =>
        (specMode
          ? specPromptFor(network?.state.data)
          : codePromptFor(useCompactPrompt, network?.state.data)) +
        pageComponentPrompt +
        componentMemoryPrompt,
      model: model(codingModel, 0.1),
      tools: [
        ...terminalTools,
        createOrUpdateFilesTool,
        readFileTool,
        verifyAppTool,
        ...pageComponentTools,
        ...componentMemoryTools,
      ],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const lastAssistantMessageText = lastAssistantTextMessageContent(result);

          if (lastAssistantMessageText && network) {
            if (lastAssistantMessageText.includes("<task_summary>")) {
              network.state.data.summary = lastAssistantMessageText;
              network.state.data.codingDone = true;
            }
          }

          return result;
        }
      }
    });

    /*
     * 4) Build engineer: gets verifyApp to pass, and stops there.
     *
     * Authoring and debugging are different jobs and the coder was doing both
     * badly - it would half-fix a compile error and wander back into writing
     * features, burning turns. This one has a narrow prompt, a low temperature
     * and one success condition.
     */
    const qaAgent = createAgent<AgentState>({
      name: "qa-agent",
      description: "Makes the build pass",
      system: ({ network }) => qaPromptFor(network?.state.data, { review: !specMode }),
      model: model(codingModel, 0.1),
      tools: [...terminalTools, createOrUpdateFilesTool, readFileTool, verifyAppTool],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.qaTries = (d.qaTries ?? 0) + 1;
            if (text && text.includes("<checks_passed>")) d.qaDone = true;
          }
          return result;
        },
      },
    });

    // 5) Designer: makes the result look intentionally designed (not AI-generic).
    const designAgent = createAgent<AgentState>({
      name: "design-agent",
      description: "Refines the UI so it doesn't look AI-generated",
      system: ({ network }) =>
        designPromptFor(network?.state.data) + componentMemoryPrompt,
      model: model(reasoningModel, 0.6),
      tools: [
        ...terminalTools,
        createOrUpdateFilesTool,
        readFileTool,
        verifyAppTool,
        critiqueDesignTool,
        ...componentMemoryTools,
      ],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (text && network && text.includes("<design_approved>")) {
            network.state.data.designDone = true;
          }
          return result;
        },
      },
    });

    const announced = new Set<string>();

    let turn = 0;

    for (const a of [planningAgent, scaffoldAgent, codeAgent, qaAgent, designAgent]) harness.harnessAgent(a);

    const network = createNetwork<AgentState>({
      name: "coding-agent-network",
      agents: [
        planningAgent,
        scaffoldAgent,
        codeAgent,
        qaAgent,
        designAgent,
      ],
      maxIter: AGENT_MAX_ITER,
      defaultState: state,
      router: async ({ network }) => {
        // Checked before anything else, so a stop ends the run at this turn
        // rather than after one more model call.
        if (isCancelled(input.projectId)) return;

        const data = network.state.data;

        // The planner asked the user something: nothing more to do until they answer.
        if (data.question) return;

        // The router runs once per turn, so it is where a turn is countable.
        // Clamped: the router can be entered once more than the ceiling as
        // the loop unwinds, and "Turn 21 of 20" reads like a bug.
        turn = Math.min(turn + 1, AGENT_MAX_ITER);
        await recordProgress(input.projectId, turn, AGENT_MAX_ITER);

        const announce = async (phase: string, label: string) => {
          if (announced.has(phase)) return;
          announced.add(phase);
          await logActivity(input.projectId, phase, label);
        };

        // 1. Plan first - but never let planning consume the whole budget.
        // A change to a finished site needs no plan; it already has one.
        if (
          ENABLE_PLAN_PASS &&
          !specMode &&
          !isFollowUp &&
          !data.plan &&
          (data.planTries ?? 0) < PLAN_ATTEMPT_LIMIT
        ) {
          await announce("plan", "Planning the app");
          return planningAgent;
        }

        // Every agent from here on writes pages, so it needs the real photos.
        await applyScoutedAssets(data);

        /*
         * 2. The shell, before anything imports it. Skipped on a follow-up,
         *    where it already exists, and bounded so a model that never emits
         *    the sentinel cannot sit here forever.
         */
        if (
          !specMode &&
          !isFollowUp &&
          !data.scaffoldDone &&
          (data.scaffoldTries ?? 0) < PHASE_ATTEMPT_LIMIT
        ) {
          await announce("scaffold", "Building the header, footer and layout");
          return scaffoldAgent;
        }

        // 3. The pages themselves.
        if (!data.codingDone) {
          await announce("code", specMode ? "Implementing the spec" : "Writing the pages");
          return codeAgent;
        }

        /*
         * Finished, with checklist items still open: back to the coder with
         * them named (src/agent/checklist.ts). At most twice - a model that
         * will not finish must not hold the run.
         */
        if (shouldSendBack(data)) {
          data.codingDone = false;
          await logActivity(
            input.projectId,
            "code",
            "Checklist items still open - back to the pages",
            pendingItems(data.checklist).map((i) => i.task).join(", "),
          );
          return codeAgent;
        }

        /*
         * 4. Make it actually build. `undefined` means verifyApp was never
         *    called, so an unverified (often broken) build must not count as
         *    done. Once the QA agent has had its attempts, fall back to the
         *    coder rather than giving up on the run.
         */
        if (data.buildPassed !== true) {
          if ((data.qaTries ?? 0) < QA_ATTEMPT_LIMIT) {
            await announce("verify", "Fixing the build");
            return qaAgent;
          }
          return codeAgent;
        }

        // 3. Design pass — de-AI the look, then self-verify.
        // Nor a redesign: the user asked for one thing to change. The one
        // exception is a taste edit - changing the style profile and sending
        // any follow-up re-runs design (and the visual critique loop below)
        // so the new look actually takes effect, without replanning or
        // rescaffolding the site's structure.
        if (designPass && !specMode && (!isFollowUp || tasteChanged) && !data.designDone) {
          await announce("design", "Refining the design");
          return designAgent;
        }

        // Done: planned, coded, verified, and design-approved.
        return;
      }
    });

    // A provider failure (out of credits, bad key, rate limit) throws out of the
    // network. Catch it so the user gets a readable message instead of a run
    // that dies silently and a UI that spins forever.
    let result;
    try {
      result = await network.run(CONVERSATION_INPUT, { state });
    } catch (e) {
      const raw = (e as Error)?.message ?? String(e);
      // A field on the error, not a pattern in its text - see provider-error.ts.
      const status = statusOf(e);
      const explain =
        status === "402"
          ? "Your model provider rejected the request: out of credits (402). Top up the provider, or switch to a local Ollama model in Settings."
          : status === "401" || status === "403"
            ? "Your model provider rejected the API key (" + status + "). Check the key in Settings."
            : status === "429"
              ? "The model provider rate-limited the request (429). Retry shortly, or choose a different model in Settings."
              : "The model provider failed: " + raw;

      await logActivity(input.projectId, "done", "Provider error");
      await step.run("save-provider-error", async () => {
        return prisma.message.create({
          data: {
            projectId: input.projectId,
            content: explain,
            role: "ASSISTANT",
            type: "ERROR",
          },
        });
      });
      return { ok: false, reason: "provider-error", status };
    }

    /*
     * Stopped by the user.
     *
     * Whatever was written stays where it is - the files are on disk and in
     * the Files tab - but nothing is finished off: no fragment, no commit,
     * nothing published. Saying so plainly beats an error the user would
     * reasonably read as a failure.
     */
    if (isCancelled(input.projectId)) {
      clearCancel(input.projectId);
      await logActivity(input.projectId, "done", "Stopped");
      await step.run("save-cancelled", async () =>
        prisma.message.create({
          data: {
            projectId: input.projectId,
            content:
              "Stopped. The files written so far are still in the sandbox and " +
              "in the preview — send another message to carry on from here.",
            role: "ASSISTANT",
            // Not an error. A stop is a decision, and only a stop can be
            // resumed - the UI keys the Resume control off this.
            type: "CANCELLED",
          },
        })
      );
      return { ok: false, reason: "cancelled" };
    }

    /*
     * The planner stopped to ask. The question is the reply; the answer will
     * be the next message, and the run after this one reads both in its
     * history. Nothing was built yet (only the planner can ask), so there is
     * nothing to verify or show.
     */
    const asked = result?.state.data.question;
    if (asked) {
      await logActivity(input.projectId, "done", "Waiting for your answer");
      await prisma.message.create({
        data: {
          projectId: input.projectId,
          role: "ASSISTANT",
          type: "QUESTION",
          content: formatQuestion(asked.text, asked.options),
        },
      });
      return { ok: true, reason: "question" };
    }

    /*
     * What happens once the agents are done, in the order the person waiting
     * cares about.
     *
     * The site is shown as soon as it passes the quick checks the agents run
     * themselves - the compiler, every route, a browser load of each page. The
     * visual review, the full suite (production build, links, forms,
     * accessibility, the app's acceptance tests) and any repair then carry on
     * in the background. On a generated app those took six minutes and more,
     * all of it spent with a finished site hidden behind a spinner. Download
     * and deploy are gated on the full result server-side (export-gate.ts), so
     * nothing leaves Pixe before it is in.
     *
     * A build that fails the quick checks is not shown early: the full pipeline
     * with repair runs first, as it always did, because repair may rescue it.
     */

    /*
     * A real snapshot before each visual refinement, so one that breaks the
     * build is undone on disk - not only in memory, which used to leave the
     * broken files for the final verification to fail the whole run over.
     */
    const critiqueCheckpoint = {
      take: async (label: string) => {
        const sandbox = await getSandbox(sandboxId);
        const files = await readWorkspaceFiles(sandbox);
        await createCheckpoint({ projectId: input.projectId, kind: "pre-refinement", label, files, generation }).catch(() => null);
        return files;
      },
      rollback: async (token: unknown) => {
        const before = manifestOf(token as Record<string, string>);
        const sandbox = await getSandbox(sandboxId);
        const now = manifestOf(await readWorkspaceFiles(sandbox));
        const d = diffManifests(before, now);
        const touched = [...d.added, ...d.modified, ...d.removed];
        const plan = planRollback({
          before,
          touched,
          afterAttempt: Object.fromEntries(touched.map((p) => [p, now[p] ?? null])),
          current: now,
        });
        if (plan.conflicts.length) return { restored: false, reason: plan.conflicts.join("; ") };
        const applied = await applyPlan(sandbox, plan);
        await syncLiveFilesAfterRestore(input.projectId, applied.written, applied.deleted);
        return { restored: true };
      },
    };

    /*
     * Visual Critique Loop: screenshot -> vision model -> targeted refinement,
     * 0-3 rounds. Runs OUTSIDE the network, so it costs zero turns from
     * AGENT_MAX_ITER. Every failure mode - no vision model configured,
     * screenshot capture failing, the vision call failing, a refinement round
     * breaking the build - leaves the files as they were.
     *
     * Returns the review's result as a check in the verification report. Info
     * severity: an optional model's opinion never blocks a build, but whether
     * it ran - and why not - is part of an honest report.
     */
    const runVisualReview = async (isStopped: () => boolean): Promise<CheckResult> => {
      if (input.previewOnly) return visualReviewSkipped("The approved Operator preview runs the standard website checks.");
      if (!(ENABLE_VISUAL_CRITIQUE && !specMode && (!isFollowUp || tasteChanged) && designBrief)) {
        return visualReviewSkipped(
          !ENABLE_VISUAL_CRITIQUE
            ? "Visual review is turned off (ENABLE_VISUAL_CRITIQUE=false)"
            : specMode
              ? "Not run for a prescriptive spec"
              : isFollowUp && !tasteChanged
                ? "Not re-run for a follow-up change"
                : "No design brief to review against",
        );
      }

      const critiqueSandboxUrl = await step.run("get-sandbox-url-for-critique", async () => {
        const sandbox = await getSandbox(sandboxId);
        return getSandboxUrl(sandbox);
      });

      const critique = await runVisualCritiqueLoop({
        sandboxUrl: critiqueSandboxUrl,
        files: result.state.data.files,
        designBrief,
        providerConfig: { ...publicConfig, apiKey },
        model,
        codingModel,
        tools: { terminalTool, createOrUpdateFilesTool, readFileTool, verifyAppTool },
        runVerification: verifyForAgent,
        checkpoint: critiqueCheckpoint,
        logActivity: (label, detail) => logActivity(input.projectId, "critique", label, detail),
        // Keeps the screenshot and the issues behind each round, so the review
        // can be looked at afterwards instead of only counted.
        store: {
          clear: () => clearCritiqueRounds(input.projectId),
          record: (round) => recordCritiqueRound({ projectId: input.projectId, ...round }),
          markOutcome: markRoundOutcome,
        },
        maxRounds: critiqueRounds,
        refinementMaxIter: VISUAL_REFINEMENT_MAX_ITER,
        isCancelled: isStopped,
      });
      result.state.data.files = critique.files;
      return visualReviewCheck(critique.roundsRun, critique.skippedReason);
    };

    const fragmentTitleGenerator = createAgent({
      name: "fragment-title-generator",
      description: "A fragment title generator",
      system: TITLE_PROMPT,
      model: model(utilityModel, 0.2, 1024),
    });

    const responseGenerator = createAgent({
      name: "response-generator",
      description: "A response generator",
      system: RESPONSE_PROMPT,
      model: model(utilityModel, 0.5, 1024),
    });

    /*
     * The title and the chat reply are decoration on a build that is already
     * done. Either call can fail - a free model overloaded, or a reasoning
     * model answering with nothing but thoughts - and that used to throw out of
     * the run after the work was finished, so nothing was saved and a site
     * that had passed verification never appeared. Now they fall back instead.
     * Independent of each other, so they run together rather than in turn.
     */
    const describe = async (agent: typeof fragmentTitleGenerator): Promise<string> => {
      try {
        const { output } = await agent.run(result.state.data.summary);
        return parseAgentOutput(output as unknown as Message).trim();
      } catch (e) {
        console.warn(`[website] ${agent.name} failed:`, (e as Error)?.message);
        return "";
      }
    };
    const [titleText, describedReply] = await Promise.all([
      describe(fragmentTitleGenerator),
      describe(responseGenerator),
    ]);
    const fragmentTitle = titleText || "Fragment";
    const summaryText = (result.state.data.summary || "")
      .replace(/<\/?task_summary>/g, "")
      .trim();
    const replyText = describedReply || summaryText || "Your site is built.";

    /*
     * The agents may have changed the data model while working. If the schema
     * moved, the client and database are regenerated before anything is
     * verified against them, and the spec learns any column that was added.
     */
    if (appSpec?.kind === "fullstack") {
      await step.run("sync-data-layer", async () => {
        const live = await readLiveFiles(input.projectId);
        const schemaNow = live["prisma/schema.prisma"] ?? null;
        if (schemaNow && schemaNow !== schemaAtGeneration) {
          const r = await syncDatabase(await getSandbox(sandboxId));
          await logActivity(input.projectId, "verify", r.ok ? "Database updated for the changed schema" : "Database update failed", r.ok ? undefined : r.output.slice(-400));
        }
        await saveAppSpec(syncSpecWithCode(appSpec!, live));
        return true;
      });
    }

    /*
     * The full verification suite, then bounded repair of what it found, then
     * the full suite again if anything was changed - see
     * src/agent/quality-pipeline.ts. The agent can claim success without ever
     * calling verifyApp (or after breaking the build), so the real thing is
     * checked here, and recorded: the report is what the project page, the
     * download and the deploy all read.
     */
    const runFullChecks = (isStopped: () => boolean, visualCheck: CheckResult) =>
      step.run("verify-and-repair", async () => {
        try {
          const sandbox = await getSandbox(sandboxId);
          // The repair agent only when the coding model can actually call tools.
          const canRepair = !input.previewOnly && !fastMode && await assessRole({ ...publicConfig, apiKey }, codingModel, "tool-calling")
            .then((a) => a.ok || !a.definitive)
            .catch(() => true);
          return await runQualityPipeline({
            projectId: input.projectId,
            trigger: isFollowUp ? "follow-up" : "build",
            generation,
            sandbox,
            makeTarget: verificationTarget,
            agentRepair: canRepair
              ? makeAgentRepairer({
                  projectId: input.projectId,
                  sandboxId,
                  model,
                  codingModel,
                  maxIter: DEFAULT_BUDGET.agentMaxIter,
                  verify: verifyForAgent,
                  logActivity: (phase, label, detail) => logActivity(input.projectId, phase, label, detail),
                })
              : undefined,
            repair: ENABLE_REPAIR && !isStopped(),
            appSpec,
            isCancelled: isStopped,
            log: (label, detail) => logActivity(input.projectId, "verify", label, detail),
            extraChecks: [visualCheck],
          });
        } catch (e) {
          console.warn("[website] verification pipeline failed:", (e as Error)?.message);
          return null;
        }
      });

    // Said in the reply, so a build that is only partly verified is never presented as fully checked.
    const verificationNote = (report: VerificationReport | null) =>
      report
        ? `\n\nVerification: ${headline(report)}.` +
          (report.repairAttempts.length
            ? ` Repair attempts: ${report.repairAttempts.map((a) => a.outcome).join(", ")}.`
            : "")
        : "";

    // What the build is made of now, repairs and refinements included.
    const currentFiles = async () => ({ ...(result.state.data.files ?? {}), ...(await readLiveFiles(input.projectId)) });

    /*
     * Keep the components this build produced, so later builds can start from
     * them instead of re-deriving the same patterns - see
     * src/lib/component-memory.ts.
     *
     * Only from a build that verified: harvesting from a failed one would fill
     * the memory with components that do not compile and hand them to the
     * next build as a good starting point. Never in spec mode: those
     * components are transcriptions of a supplied spec, not this account's own
     * design decisions.
     */
    const rememberComponents = async (files: Record<string, string>) => {
      if (specMode || !ownerId) return;
      await step.run("remember-components", async () => {
        try {
          const { saved } = await harvestComponents({
            userId: ownerId,
            projectId: input.projectId,
            files,
            styleKey: designStyleKey,
          });
          if (saved > 0) {
            await logActivity(input.projectId, "done", "Saved components", `${saved} component(s) kept for later builds`);
          }
        } catch (e) {
          // A memory that fails to record must not fail the build.
          console.warn("[component-memory] harvest failed:", (e as Error)?.message);
        }
        return true;
      });
    };

    const sandboxUrl = await step.run("get-sandbox-url", async () => {
      const sandbox = await getSandbox(sandboxId);
      return getSandboxUrl(sandbox);
    });

    // Settled long ago unless no agent after the planner ever ran.
    const assetManifest = (await scouting)?.manifest ?? [];

    /*
     * The quick gate. The network only ends cleanly once a verifyApp call has
     * passed, but the design pass can write after that, so it is run once more
     * on what is actually there now.
     */
    /*
     * A build that ran out of turns has often written pages that work. Those
     * are shown - marked as unfinished, with Continue to carry on from them -
     * rather than thrown behind "The agent stopped after 40 turns", which
     * hid a working site and invited starting again from nothing.
     */
    const unfinished = !result.state.data.summary;
    const quickPassed = !unfinished || Object.keys(result.state.data.files ?? {}).length > 0
      ? await step.run("quick-gate", async () => {
          try {
            const report = await runVerification(await verificationTarget(), { mode: "quick" });
            const passed = agentGatePassed(report);
            appendTrace(input.projectId, currentRunId(), {
              kind: "note", agent: "quick-gate", label: `gate: Quick checks ${passed ? "passed" : "failed"}`, detail: headline(report),
            });
            if (!passed) await logActivity(input.projectId, "verify", "Quick checks failed", headline(report));
            return passed;
          } catch (e) {
            console.warn("[website] quick gate failed to run:", (e as Error)?.message);
            return false;
          }
        })
      : false;

    const filesBeforeFullChecks = await currentFiles();
    if (Object.keys(filesBeforeFullChecks).length > 0) {
      await step.run("save-website-version", async () => {
        const checkpoint = await saveWebsiteVersion({
          projectId: input.projectId,
          kind: "version",
          label: fragmentTitle === "Fragment" ? (isFollowUp ? "Website changes" : "Website build") : fragmentTitle,
          request: input.value,
          operatorJobId: input.operatorJobId,
          sandbox: await getSandbox(sandboxId),
          generation,
          isCancelled: () => isCancelled(input.projectId),
        }).catch(async (error: Error) => {
          await logActivity(input.projectId, "verify", "Could not save the website version", error.message);
          return null;
        });
        return checkpoint?.id ?? null;
      });
    }
    if (quickPassed && Object.keys(filesBeforeFullChecks).length > 0) {
      const files = filesBeforeFullChecks;
      const baseText = unfinished
        ? `I ran out of turns (${AGENT_MAX_ITER}) before finishing, but what is built so far works - the preview shows it. ` +
          "Press Continue to carry on from here; nothing that was written is thrown away."
        : replyText;
      const fullStack = appSpec?.kind === "fullstack";
      const pendingNote =
        "\n\nVerification: the quick checks passed. The full checks (production build, links, forms, " +
        (fullStack ? "accessibility and the app's own tests" : "accessibility") +
        (ENABLE_VISUAL_CRITIQUE && !specMode && (!isFollowUp || tasteChanged) && designBrief ? ", plus a visual review" : "") +
        ") are running now; download and deploy unlock when they finish.";

      // The turn counter belongs to the agents, who are done.
      await clearProgress(input.projectId);
      const saved = await step.run("save-result", async () =>
        prisma.message.create({
          data: {
            projectId: input.projectId,
            content: baseText + pendingNote,
            role: "ASSISTANT",
            // PARTIAL shows the site like RESULT does, and offers Continue.
            type: unfinished ? "PARTIAL" : "RESULT",
            fragment: {
              create: {
                sandboxUrl,
                title: fragmentTitle,
                files,
                // Prisma's Json input type doesn't structurally accept a typed
                // array without help - assetManifest is genuinely an array.
                assetManifest: assetManifest as object,
              },
            },
          },
          select: { id: true, fragment: { select: { id: true } } },
        }),
      );
      await logActivity(input.projectId, "done", "Ready", `${Object.keys(files).length} file(s) - the full checks carry on in the background`);

      runInBackground(input.projectId, async (isStopped) => {
        // Polishing an unfinished site is wasted: Continue will change it.
        const visualCheck = unfinished ? visualReviewSkipped("Not run for an unfinished build") : await runVisualReview(isStopped);
        const quality = isStopped() ? null : await runFullChecks(isStopped, visualCheck);

        if (isStopped()) {
          await logActivity(input.projectId, "verify", "Full checks stopped before they finished");
          await prisma.message
            .update({
              where: { id: saved.id },
              data: { content: baseText + "\n\nVerification: the quick checks passed; the full checks were stopped before they finished." },
            })
            .catch(() => {});
          // A Stop meant for this work must not cancel the next thing the user starts.
          clearCancel(input.projectId);
          return;
        }

        const report = quality?.report ?? null;
        const finalFiles = await currentFiles();
        // The reply and the Files tab describe the build as it ended up, refinements and repairs included.
        await prisma.message.update({ where: { id: saved.id }, data: { content: baseText + verificationNote(report) } });
        if (saved.fragment) {
          await prisma.fragment.update({ where: { id: saved.fragment.id }, data: { files: finalFiles } });
        }
        const passed = report ? report.outcome !== "failed" : false;
        await logActivity(
          input.projectId,
          "verify",
          passed ? "Full checks finished" : "Full checks found problems",
          report ? headline(report) : "The full checks could not run",
        );
        if (passed && !unfinished) await rememberComponents(finalFiles);
      });

      return {
        url: sandboxUrl,
        title: "Fragment",
        files,
        summary: result.state.data.summary,
        verification: "pending",
      };
    }

    /*
     * Not ready to show: the agent never finished, or what it left fails the
     * quick checks. The visual review is skipped - polishing a build that does
     * not run is wasted - and the full pipeline gets its chance to repair it
     * before anything is said.
     */
    const quality = result.state.data.summary
      ? await runFullChecks(() => isCancelled(input.projectId), visualReviewSkipped("The build did not pass its quick checks"))
      : null;

    // If the pipeline itself could not run, the quick suite is the gate.
    const finalReport = quality?.report ?? null;
    const fallback = finalReport ? null : await verifyForAgent();
    const finalPassed = finalReport ? finalReport.outcome !== "failed" : Boolean(fallback?.passed);
    const finalText = finalReport ? formatForAgent(finalReport) : fallback?.report ?? "";

    const builtFiles = await currentFiles();
    const fileCount = Object.keys(builtFiles).length;

    const isError =
      !result.state.data.summary || fileCount === 0 || !finalPassed;

    // Explain WHY it failed instead of a blanket 'something went wrong'. The
    // usual cause is the agent burning every turn on rate-limited (429) calls
    // and never emitting <task_summary>.
    const errorMessage = !result.state.data.summary
      ? `The agent stopped after ${AGENT_MAX_ITER} turns without finishing` +
        (fileCount === 0
          ? " and wrote no files."
          : ` (it wrote ${fileCount} file(s)).`) +
        " This usually means the model was rate-limited (429) or is not following" +
        " the tool instructions. Try a different model in Settings, or retry shortly."
      : fileCount === 0
        ? "The agent finished but produced no files. Try a different model in Settings."
        : "The generated app did not pass verification:\n\n" +
          finalText.slice(0, 1500);

    await step.run("finish-activity", async () => {
      await logActivity(
        input.projectId,
        "done",
        isError ? "Finished with problems" : "Done",
        isError ? undefined : `${fileCount} file(s) generated`
      );
      return true;
    });

    if (!isError) await rememberComponents(builtFiles);

    await step.run("save-result", async () => {
      if (isError) {
        return await prisma.message.create({
          data: {
            projectId: input.projectId,
            content: errorMessage,
            role: "ASSISTANT",
            type: "ERROR"
          },
        });
      }

      return await prisma.message.create({
        data: {
          projectId: input.projectId,
          content: replyText + verificationNote(finalReport),
          role: "ASSISTANT",
          type: "RESULT",
          fragment: {
            create: {
              sandboxUrl: sandboxUrl,
              title: fragmentTitle,
              files: builtFiles,
              assetManifest: assetManifest as object,
            }
          }
        }
      });
    });

    return {
      url: sandboxUrl,
      title: "Fragment",
      files: builtFiles,
      summary: result.state.data.summary,
      verification: finalReport?.outcome ?? null,
    };
}

function visualReviewSkipped(reason: string): CheckResult {
  return {
    id: "visual-review",
    category: "visual",
    name: "Visual design review",
    status: "skipped",
    severity: "info",
    message: reason,
    skippedReason: reason,
    repairable: false,
    durationMs: 0,
  };
}

/** The visual review's outcome as a report entry - never blocking, always explained. */
function visualReviewCheck(roundsRun: number, skippedReason?: string): CheckResult {
  const reasons: Record<string, { status: CheckResult["status"]; message: string }> = {
    "no-vision-model": { status: "skipped", message: "No vision-capable model is configured, so the screenshot review did not run" },
    "screenshot-failed": { status: "error", message: "A screenshot could not be captured, so the review did not run" },
    "vision-call-failed": { status: "error", message: "The vision model call failed; see the activity log for the cause" },
    "refinement-error": { status: "failed", message: "A visual refinement failed part-way and was undone" },
    "refinement-broke-build": { status: "failed", message: "A visual refinement broke the build and was undone" },
  };
  const r = skippedReason ? reasons[skippedReason] : undefined;
  return {
    id: "visual-review",
    category: "visual",
    name: "Visual design review",
    status: r?.status ?? "passed",
    severity: "info",
    message: r?.message ?? `The screenshot review ran ${roundsRun} round(s)`,
    ...(r?.status === "skipped" ? { skippedReason: r.message } : {}),
    repairable: false,
    durationMs: 0,
  };
}
