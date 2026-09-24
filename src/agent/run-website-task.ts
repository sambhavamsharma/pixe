import {
  createAgent,
  createTool,
  createNetwork,
  Tool,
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
  SANDBOX_INTERNAL_PORT,
} from "@/inngest/sandbox";
import { z } from "zod";
import { RESPONSE_PROMPT, TITLE_PROMPT } from "@/prompt";
import {
  WEBSITE_BUILD_PROMPT,
  WEBSITE_BUILD_PROMPT_COMPACT,
  WEBSITE_DESIGN_PROMPT,
  WEBSITE_PLAN_PROMPT,
  WEBSITE_QA_PROMPT,
  WEBSITE_SCAFFOLD_PROMPT,
} from "@/prompt-website";
import prisma from "@/lib/db";
import {
  checkFileContent,
  ensureLayoutStyles,
  localImportSpecifiers,
} from "@/lib/file-content";
import { attachmentNote, stageAttachments } from "@/lib/attachment-assets";
import {
  CONVERSATION_INPUT,
  conversationMessages,
} from "@/lib/conversation";
import { toolParams } from "@/lib/tool-schema";
import {
  clearCancel,
  isCancelled,
  readLiveFiles,
  recordLiveFile,
  recordProgress,
  recordSandboxUrl,
} from "@/lib/run-context";
import {
  PROVIDER_INFO,
  resolveProviderConfig,
  type ProviderId,
} from "@/lib/providers";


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
const AGENT_MAX_ITER = Number(process.env.AGENT_MAX_ITER ?? 12);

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

/**
 * Run tool work, using an Inngest step when one exists.
 *
 * This pipeline runs outside Inngest, so agent-kit passes no `step`. The old
 * `step?.run(...)` form then short-circuits to undefined and the work never
 * happens - the tool looks like it was called but nothing is written.
 */
const withStep = async <T>(
  step: { run: (id: string, fn: () => Promise<T>) => Promise<T> } | undefined,
  id: string,
  fn: () => Promise<T>
): Promise<T> => (step ? step.run(id, fn) : fn());

/**
 * Local files a just-written module imports but which do not exist yet.
 *
 * The agent's habitual failure is to write app/page.tsx as five imported
 * sections and then run out of turns before writing any of them - the build
 * then fails on five TS2307s and a 500. Verification does catch it, but only
 * after a type-check and a render, which on a slow model is most of a turn
 * budget. Checking at the write costs nothing and tells it immediately.
 */
const missingLocalImports = async (
  sandbox: { files: { read(p: string): Promise<string> } },
  filePath: string,
  content: string,
): Promise<string[]> => {
  const missing: string[] = [];

  for (const { specifier, candidates } of localImportSpecifiers(
    filePath,
    content,
  )) {
    let found = false;
    for (const candidate of candidates) {
      try {
        await sandbox.files.read(candidate);
        found = true;
        break;
      } catch {
        // Not this one; try the next extension.
      }
    }
    if (!found) missing.push(specifier);
  }

  return missing;
};

/** The string body of a message, when it has one (a tool call does not). */
const textBody = (message: Message): string | null =>
  "content" in message && typeof message.content === "string"
    ? message.content
    : null;

const parseAgentOutput = (value: Message) => {
  const output = (value as any)[0];

  if (output.type !== "text") {
    return "Fragment";
  }

  if (Array.isArray(output.content)) {
    return output.content.map((txt: any) => txt).join("");
  } else {
    return output.content;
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
}) {
  // Stand-in for Inngest's step API so the pipeline body is unchanged.
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn(),
  };

    // Resolve the provider the project's owner picked in Settings (falling back
    // to env, then provider defaults) so each run uses the current choice.
    //
    // SECURITY: step output is persisted in Inngest's run history and rendered
    // in its dashboard, so the API key must never be returned from a step. We
    // return only non-secret fields here and load the key separately below.
    const loadConfig = async () => {
      const project = await prisma.project.findUnique({
        where: { id: input.projectId },
        select: { userId: true },
      });

      const settings = project
        ? await prisma.settings.findUnique({ where: { userId: project.userId } })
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

    await step.run("start-activity", async () => {
      await prisma.activityEvent.deleteMany({ where: { projectId: input.projectId } });
      await logActivity(input.projectId, "setup", "Preparing the sandbox");
      return true;
    });

    const sandboxId = await step.run("get-sandbox-id", async () => {
      const sandbox = await createSandbox();
      // Recorded now rather than at the end of the run: the sandbox is already
      // serving, and it hot-reloads as files land, so the Preview tab can show
      // the site being built instead of staying blank until everything is done.
      await recordSandboxUrl(input.projectId, getSandboxUrl(sandbox));
      // The shared workspace now holds this project, so opening another one
      // knows its preview has to be restored before it can be shown.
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
      const count = await prisma.fragment.count({
        where: { message: { projectId: input.projectId } },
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
      },
      { messages: conversationMessages(priorMessages, promptValue) }
    );

    // --- Shared tools (all reference the same sandbox) -----------------------

    const terminalTool = createTool({
      name: "terminal",
      description: "Use terminal to run commands",
      parameters: toolParams({
        command: z.string(),
      }),
      handler: async ({ command }, { step }) => {
        return await withStep(step, "terminal", async () => {
          const buffers = { stdout: "", stderr: "" };

          try {
            const sandbox = await getSandbox(sandboxId);
            const result = await sandbox.commands.run(command, {
              onStdout: (data: string) => {
                buffers.stdout += data;
              },
              onStderr: (data: string) => {
                buffers.stderr += data;
              },
            });
            return result.stdout;
          } catch (e) {
            console.error(
              `Command failed: ${e} \nstdout: ${buffers.stdout}\nstderr: ${buffers.stderr}`
            );
            return `Command failed: ${e} \nstdout: ${buffers.stdout}\nstderr: ${buffers.stderr}`;
          }
        });
      },
    });

    // ONE file per call, enforced by the schema.
    //
    // This tool used to take an array of files. Models batched a whole app into
    // a single call, and a tool-call argument containing several pages of JSX —
    // with backticks, quotes and newlines — regularly came back as malformed
    // JSON, which killed the run ("Failed to parse JSON with backticks").
    // Repo mode never hit this because its edits are small. One file per call
    // keeps each payload small enough to survive serialisation.
    const createOrUpdateFilesTool = createTool({
      name: "createOrUpdateFiles",
      description:
        "Create or update ONE file in the sandbox. Call it once per file — never try to send several files in a single call.",
      parameters: toolParams({
        path: z.string().describe('Relative path, e.g. "app/page.tsx"'),
        content: z.string().describe("The complete contents of that one file"),
      }),
      handler: async (
        { path: filePath, content },
        { step, network }: Tool.Options<AgentState>
      ) => {
        // Reject content that cannot compile before it reaches disk, and hand
        // the model a corrective message instead of a broken file.
        const checked = checkFileContent(filePath, content);
        if (checked.error) return checked.error;

        // Restores the stylesheet import if the root layout lost it. Without
        // it every Tailwind class is inert and the site renders as raw HTML,
        // while still compiling and returning 200.
        const styled = ensureLayoutStyles(filePath, checked.content);

        const result = await withStep<
          | {
              path: string;
              content: string;
              missing: string[];
              repairedStyles: boolean;
            }
          | string
        >(
          step,
          "createOrUpdateFiles",
          async () => {
          try {
            const sandbox = await getSandbox(sandboxId);
            await sandbox.files.write(filePath, styled.content);
            await logActivity(input.projectId, "code", "Wrote file", filePath);
            // Surfaces it in the Files tab straight away, rather than at the
            // end of the run when the fragment is finally created.
            await recordLiveFile(input.projectId, filePath, styled.content);
            const missing = await missingLocalImports(
              sandbox,
              filePath,
              styled.content,
            );
            return {
              path: filePath,
              content: styled.content,
              missing,
              repairedStyles: styled.repaired,
            };
          } catch (e) {
            return "Error: " + e;
          }
          }
        );

        if (result && typeof result === "object") {
          const written = result as {
            path: string;
            content: string;
            missing: string[];
            repairedStyles: boolean;
          };
          network.state.data.files = {
            ...(network.state.data.files || {}),
            [written.path]: written.content,
          };

          if (written.repairedStyles) {
            await logActivity(
              input.projectId,
              "code",
              "Restored the stylesheet import",
              written.path,
            );
          }

          if (written.missing.length) {
            await logActivity(
              input.projectId,
              "code",
              "Missing imports",
              `${written.path} needs ${written.missing.join(", ")}`,
            );
            return (
              `OK: wrote ${written.path}, but it imports ` +
              written.missing.map((m) => `"${m}"`).join(", ") +
              ` — and ${written.missing.length === 1 ? "that file does" : "those files do"}` +
              ` not exist. Create ${written.missing.length === 1 ? "it" : "each of them"}` +
              ` now with createOrUpdateFiles, or rewrite ${written.path} with the` +
              ` markup inline. The page cannot render until then, so do this` +
              ` before calling verifyApp.`
            );
          }

          return (
            `OK: wrote ${written.path}` +
            (written.repairedStyles
              ? `. Note: it was missing \`import "./globals.css"\`, which has ` +
                `been added - without it no Tailwind class does anything. Keep ` +
                `that import in every version of this file.`
              : "")
          );
        }
        return typeof result === "string" ? result : "Error: write failed";
      },
    });

    const readFileTool = createTool({
      name: "readFile",
      description: "Read a file from the sandbox",
      parameters: toolParams({
        files: z.array(z.string()),
      }),
      handler: async ({ files }, { step }) => {
        return await withStep(step, "readFiles", async () => {
          try {
            const sandbox = await getSandbox(sandboxId);
            const contents = [];
            for (const file of files) {
              const content = await sandbox.files.read(file);
              contents.push({ path: file, content });
            }
            return JSON.stringify(contents);
          } catch (e) {
            return "Error: " + e;
          }
        });
      },
    });

    // Verifies the app without building/starting it: type-checks with tsc and
    // confirms the already-running dev server renders the page (HTTP 200).
    // Gates task completion via network.state.data.buildPassed.
    // Deterministic build check, shared by the agent's verifyApp tool and the
    // final server-side gate. Type-checks and confirms the page renders.
    const runVerification = async (): Promise<{
      passed: boolean;
      report: string;
    }> => {
      const buffers = { stdout: "", stderr: "" };
      try {
        const sandbox = await getSandbox(sandboxId);

        const tsc = await sandbox.commands.run(
          "cd /home/user && (npx tsc --noEmit 2>&1 || true) | head -c 6000",
          {
            onStdout: (data: string) => {
              buffers.stdout += data;
            },
            onStderr: (data: string) => {
              buffers.stderr += data;
            },
          }
        );
        const tscOut = (tsc.stdout || buffers.stdout || "").trim();

        /*
         * Check every route, not just "/".
         *
         * Now that a build is a multi-page site, "/" rendering says nothing
         * about /about or /menu - and a 500 on one of those is exactly the kind
         * of half-finished result that used to pass verification and reach the
         * preview broken.
         */
        const found = await sandbox.commands.run(
          `cd /home/user && find app -name 'page.tsx' -not -path '*/node_modules/*' 2>/dev/null || true`
        );
        const routes = [
          ...new Set(
            (found.stdout || "")
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              // A dynamic segment needs a parameter we have no way to guess.
              .filter((file) => !file.includes("["))
              .map(
                (file) =>
                  "/" +
                  file
                    .replace(/^app\/?/, "")
                    .replace(/\/?page\.tsx$/, "")
              )
              .map((route) => (route.length > 1 ? route.replace(/\/$/, "") : "/"))
              .concat("/")
          ),
        ];

        const brokenRoutes: string[] = [];
        for (const route of routes) {
          const res = await sandbox.commands.run(
            `curl -s -o /dev/null -w "%{http_code}" http://localhost:${SANDBOX_INTERNAL_PORT}${route} || true`
          );
          const code = (res.stdout || "").trim();
          if (code !== "200") {
            brokenRoutes.push(`${route} returned ${code || "no response"}`);
          }
        }

        // The untouched create-next-app template compiles and returns 200, so
        // tsc+HTTP alone would pass even when the agent built nothing. Require
        // that app/page.tsx is no longer the starter page.
        /*
         * A layout without the stylesheet import compiles and serves 200 while
         * rendering completely unstyled, so nothing else in this check would
         * notice. Writes are repaired, but a file could arrive by another route
         * - the terminal tool, say - so the invariant is checked here too.
         */
        let stylesMissing = false;
        try {
          const layout = await sandbox.files.read("/home/user/app/layout.tsx");
          stylesMissing = !/import\s+["']\.\/globals\.css["']/.test(layout);
        } catch {
          // A missing layout is reported by the render check below.
        }

        let pageReplaced = true;
        let pageMissing = false;
        try {
          const pageSrc = await sandbox.files.read("/home/user/app/page.tsx");
          pageReplaced = !pageSrc.includes("Get started by editing");
        } catch {
          // Not the same failure at all: the file is not there to read. Saying
          // "still the starter page" here sent the agent off rewriting a file
          // it had already written.
          pageReplaced = false;
          pageMissing = true;
        }

        const typesOk = tscOut.length === 0;
        const pageOk = brokenRoutes.length === 0;
        if (typesOk && pageOk && pageReplaced && !stylesMissing) {
          return {
            passed: true,
            report:
              `OK — TypeScript is clean and all ${routes.length} route(s) ` +
              `render (HTTP 200): ${routes.join(", ")}.`,
          };
        }

        let report =
          "VERIFICATION FAILED — fix the following, then call verifyApp again:\n";
        if (!typesOk) report += `
[TypeScript errors]
${tscOut}
`;
        if (stylesMissing) {
          report +=
            "\n[No styling] app/layout.tsx does not import ./globals.css, so " +
            "Tailwind is not loaded and every className is doing nothing - the " +
            "site renders as unstyled HTML. Add `import \"./globals.css\";` at " +
            "the top of app/layout.tsx.\n";
        }

        if (pageMissing) {
          report +=
            "\n[Missing] app/page.tsx could not be read. Write it with" +
            " createOrUpdateFiles.\n";
        } else if (!pageReplaced) {
          report +=
            "\n[Not built] app/page.tsx is still the default Next.js starter page." +
            " You must replace it with the requested UI using createOrUpdateFiles.\n";
        }
        if (!pageOk) {
          report += `
[Page render] These routes did not return HTTP 200:
${brokenRoutes.map((r) => `  ${r}`).join("\n")}
`;
          // The status on its own says nothing about what to change. The dev
          // server log holds the actual compile error.
          const log = await readServerLog(1200);
          if (log) report += `\n[Dev server output]\n${log}\n`;
        }
        return { passed: false, report };
      } catch (e) {
        return {
          passed: false,
          report: `verifyApp error: ${e}
stdout: ${buffers.stdout}
stderr: ${buffers.stderr}`,
        };
      }
    };
    const verifyAppTool = createTool({
      name: "verifyApp",
      description:
        "Type-check the project and confirm the running dev server renders the page. Returns 'OK' or the errors to fix. Does NOT build/start the app, so it is always safe to call. You MUST call this before finishing.",
      parameters: toolParams({}),
      handler: async (_args, { step, network }: Tool.Options<AgentState>) => {
        return await withStep(step, "verifyApp", async () => {
          // Announced before it runs, not after. A type-check plus a render
          // check takes a couple of minutes, and logging only the result left
          // the feed silent throughout - which reads as the run having died.
          await logActivity(input.projectId, "verify", "Running checks");
          const { passed, report } = await runVerification();
          network.state.data.buildPassed = passed;
          await logActivity(
            input.projectId,
            "verify",
            passed ? "Checks passed" : "Checks failed"
          );

          // Report how much the agent has actually built. Cheap models tend to
          // dump everything into page.tsx; surfacing the count nudges them to
          // split the UI into components before finishing.
          const written = Object.keys(network.state.data.files || {});
          const inventory =
            "\n\nFiles you have created so far (" +
            written.length +
            "): " +
            (written.join(", ") || "none") +
            (written.length < 3
              ? "\nThis is too few. Split the UI into separate component files under app/ and create them now."
              : "");

          return report + inventory;
        });
      },
    });

    // --- Agents --------------------------------------------------------------

    // 1) Planner: turns the request into a concrete, buildable plan. No tools.
    const planningAgent = createAgent<AgentState>({
      name: "planning-agent",
      description: "Plans the app before any code is written",
      system: WEBSITE_PLAN_PROMPT,
      model: model(reasoningModel, 0.3),
      // The planner keeps the read-only tools. It does not need them to plan,
      // but the conversation may already contain tool calls and the model will
      // try to reuse them; without these it requests a tool that does not exist
      // and the provider rejects the whole turn.
      tools: [terminalTool, readFileTool],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.planTries = (d.planTries ?? 0) + 1;
            if (text) d.plan = text;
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
      system: WEBSITE_SCAFFOLD_PROMPT,
      model: model(codingModel, 0.2),
      tools: [createOrUpdateFilesTool, readFileTool],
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
      system: useCompactPrompt
        ? WEBSITE_BUILD_PROMPT_COMPACT
        : WEBSITE_BUILD_PROMPT,
      model: model(codingModel, 0.1),
      tools: [terminalTool, createOrUpdateFilesTool, readFileTool, verifyAppTool],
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
      system: WEBSITE_QA_PROMPT,
      model: model(codingModel, 0.1),
      tools: [terminalTool, createOrUpdateFilesTool, readFileTool, verifyAppTool],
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
      system: WEBSITE_DESIGN_PROMPT,
      model: model(reasoningModel, 0.6),
      tools: [terminalTool, createOrUpdateFilesTool, readFileTool, verifyAppTool],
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
          !isFollowUp &&
          !data.plan &&
          (data.planTries ?? 0) < PLAN_ATTEMPT_LIMIT
        ) {
          await announce("plan", "Planning the app");
          return planningAgent;
        }

        /*
         * 2. The shell, before anything imports it. Skipped on a follow-up,
         *    where it already exists, and bounded so a model that never emits
         *    the sentinel cannot sit here forever.
         */
        if (
          !isFollowUp &&
          !data.scaffoldDone &&
          (data.scaffoldTries ?? 0) < PHASE_ATTEMPT_LIMIT
        ) {
          await announce("scaffold", "Building the header, footer and layout");
          return scaffoldAgent;
        }

        // 3. The pages themselves.
        if (!data.codingDone) {
          await announce("code", "Writing the pages");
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
        // Nor a redesign: the user asked for one thing to change.
        if (ENABLE_DESIGN_PASS && !isFollowUp && !data.designDone) {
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
      const status = /status code:\s*(\d+)/.exec(raw)?.[1];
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

    const {
      output: fragmentTitleOutput
    } = await fragmentTitleGenerator.run(result.state.data.summary);

    const {
      output: responseOutput
    } = await responseGenerator.run(result.state.data.summary);

    const fileCount = Object.keys(result.state.data.files || {}).length;

    // Final, deterministic gate. The agent can claim success without ever
    // calling verifyApp (or after breaking the build), so re-check the real
    // thing here. A generated app that does not compile is never a success.
    const finalCheck = await step.run("final-verification", async () => {
      return await runVerification();
    });

    const isError =
      !result.state.data.summary || fileCount === 0 || !finalCheck.passed;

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
        : "The generated app does not compile:\n\n" +
          finalCheck.report.slice(0, 1500);

    const sandboxUrl = await step.run("get-sandbox-url", async () => {
      const sandbox = await getSandbox(sandboxId);
      return getSandboxUrl(sandbox);
    });

    await step.run("finish-activity", async () => {
      await logActivity(
        input.projectId,
        "done",
        isError ? "Finished with problems" : "Done",
        isError ? undefined : `${fileCount} file(s) generated`
      );
      return true;
    });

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
          content: parseAgentOutput(responseOutput as any),
          role: "ASSISTANT",
          type: "RESULT",
          fragment: {
            create: {
              sandboxUrl: sandboxUrl,
              title: parseAgentOutput(fragmentTitleOutput as any),
              files: result.state.data.files,
            }
          }
        }
      });
    });

    return {
      url: sandboxUrl,
      title: "Fragment",
      files: result.state.data.files,
      summary: result.state.data.summary,
    };
}
