import {
  createAgent,
  createTool,
  createNetwork,
  Tool,
  type Message,
  createState,
} from "@inngest/agent-kit";
import { makeModelFactory } from "@/lib/model";
import { z } from "zod";

import { lastAssistantTextMessageContent } from "@/inngest/utils";
import {
  getChangedFileContents,
  getDiff,
  commitAll,
  commitsAhead,
  openRepoWorkspace,
  detectCheckCommands,
  detectPackageManager,
  ensureBaseline,
  readBaseline,
  readRepoFile,
  runCheckCommands,
  asksToFixChecks,
  summariseChecks,
  pushBranch,
  run,
  runIntegrationChecks,
  sh,
  truncate,
  sameNamedFiles,
  writeRepoFile,
  type RepoWorkspace,
} from "@/inngest/repo-workspace";
import {
  EDIT_PROMPT,
  EXPLORE_PROMPT,
  INTEGRATION_PROMPT,
  PLAN_PROMPT,
  RESPONSE_PROMPT,
  TITLE_PROMPT,
} from "@/prompt";
import prisma from "@/lib/db";
import { checkFileContent } from "@/lib/file-content";
import {
  CONVERSATION_INPUT,
  conversationMessages,
} from "@/lib/conversation";
import { toolParams } from "@/lib/tool-schema";
import { clearCancel, isCancelled, recordProgress } from "@/lib/run-context";
import { currentGeneration } from "@/lib/checkpoints";
import { completeQualityRun, startQualityRun } from "@/lib/quality-store";
import { repoChecksToResults } from "@/lib/repo-quality";
import { recordingSteps } from "@/lib/run-records";
import { buildReport } from "@/lib/verification/aggregate";
import {
  resolveProviderConfig,
} from "@/lib/providers";
import { statusOf } from "@/lib/provider-error";
import { settingsForRun } from "@/lib/run-settings";
import { createRunHarness } from "@/agent/harness";
import { applyEdit } from "@/lib/text-edit";
import { shouldSendBack, pendingItems, type ChecklistItem } from "@/agent/checklist";
import { createAskUserTool, questionsAllowed } from "@/agent/ask-user-tool";
import { lessonsPromptFor } from "@/lib/lessons";
import { formatQuestion } from "@/lib/question-format";
import { repoInstructionsBlock } from "@/lib/repo-instructions";

interface AgentState {
  /** The planner asked the user something; the run ends here (src/agent/ask-user-tool.ts). */
  question?: { text: string; options: string[] } | null;
  /** The change's checklist (src/agent/checklist.ts). */
  checklist?: ChecklistItem[];
  checklistNudges?: number;
  findings?: string;
  plan?: string;
  summary: string;
  checksPassed?: boolean;
  checksOutput?: string;
  /** Set once the branch is conflict-free and actually merges into the base. */
  integrationPassed?: boolean;
  integrationOutput?: string;
  integrationTries?: number;
  edits: number;
  /** New paths writeFile refused once because a same-named file exists. */
  duplicateWarned?: string[];
  /**
   * Git operations the agent performed that changed the repository without
   * changing a file - creating a branch, staging, tagging.
   */
  repoOps: number;
  /** Branches the run created, which may not be the one checked out. */
  createdBranches?: string[];
  // Per-phase attempt counters. A phase whose agent never emits its sentinel
  // tag would otherwise be re-selected by the router forever and consume the
  // entire iteration budget, so each phase gives up and moves on.
  exploreTries: number;
  planTries: number;
  editTries?: number;
}

/**
 * Turns the integration engineer gets before the branch is handed back as-is.
 *
 * Resolving a real conflict with a moved base branch takes a few rounds of
 * read-edit-verify, so this is not one or two; but a model that cannot land it
 * in this many is not going to.
 */
const INTEGRATION_ATTEMPT_LIMIT = 8;

/**
 * Turns the editor gets to produce a <task_summary>.
 *
 * Generous, since a real change is read-edit-check-fix several times over, but
 * far short of the whole budget - an agent that has not finished in this many
 * is stuck, and forty turns of being stuck costs money and tells nobody
 * anything.
 */
const EDIT_ATTEMPT_LIMIT = 14;

/** After this many attempts, accept an agent's raw output for its phase. */
const PHASE_ATTEMPT_LIMIT = 2;

export type RepoPhase = "explore" | "plan" | "edit" | "integrate";

/** The parts of the network state the router decides on. */
export type RepoRouterState = Pick<
  AgentState,
  | "findings"
  | "plan"
  | "summary"
  | "checksPassed"
  | "edits"
  | "repoOps"
  | "integrationPassed"
  | "integrationTries"
  | "exploreTries"
  | "planTries"
  | "editTries"
>;

/**
 * Which phase runs next, or null when the run is over. Pure, so the bounds
 * are testable without a model or a repository (run-task.test.ts).
 *
 * Every branch that can select a phase is bounded by that phase's attempt
 * limit. Two used not to be: after the editor's fourteen turns, "checks are
 * still failing" and "nothing has changed yet" each re-selected it with no
 * limit at all, so a model that could not get the checks green - or the
 * "fruity" case described below, a request needing no file edit - held the
 * loop until AGENT_MAX_ITER, the exact outcome EDIT_ATTEMPT_LIMIT exists to
 * prevent. Falling out of the router is safe: the run is then reported as
 * failed checks, or as having changed nothing, never as a success.
 */
export function chooseRepoPhase(d: RepoRouterState): RepoPhase | null {
  // Give up on a phase once it has had its attempts, so a model that
  // never emits the sentinel tag cannot consume the whole budget.
  if (!d.findings && (d.exploreTries ?? 0) < PHASE_ATTEMPT_LIMIT) return "explore";
  if (!d.plan && (d.planTries ?? 0) < PHASE_ATTEMPT_LIMIT) return "plan";

  const nothingDone = (d.edits ?? 0) === 0 && (d.repoOps ?? 0) === 0;

  /*
   * A summary only counts once the repo's own checks are green and
   * something was actually changed. Bounded, because an agent that
   * never prints the tag would otherwise hold the loop until the
   * ceiling: asked only to "make a new branch named fruity" - which
   * needs no file edit at all - one spent all forty turns looking for
   * something to change and finished with nothing to show.
   */
  if ((d.editTries ?? 0) < EDIT_ATTEMPT_LIMIT) {
    if (!d.summary || d.checksPassed === false || nothingDone) return "edit";
  }

  // Out of edit attempts with nothing to show: checking whether an
  // unchanged branch merges tells nobody anything.
  if (nothingDone) return null;

  /*
   * Finally: is this branch actually mergeable? Bounded, so a model
   * that cannot resolve a conflict hands back a branch with an honest
   * report rather than looping until the budget is gone.
   */
  if (d.integrationPassed !== true && (d.integrationTries ?? 0) < INTEGRATION_ATTEMPT_LIMIT) {
    return "integrate";
  }
  return null;
}

/**
 * File paths a plan or findings mention ("sum.js", "src/lib/text.ts"), in
 * order, without repeats. The repo editor is shown these files when it has
 * changed nothing yet. Version numbers and sentence ends are not paths: a
 * path's extension starts with a letter.
 */
export function filesNamedIn(text: string, limit = 12): string[] {
  const found = text.match(/[\w./-]*\w\.[A-Za-z][A-Za-z0-9]{0,4}\b/g) ?? [];
  return [...new Set(found.map((f) => f.replace(/^\.\//, "")))].slice(0, limit);
}

/**
 * Record a phase's output. Prefers properly tagged output, but falls back to
 * whatever the model produced once it has had enough attempts — a stuck phase
 * is worse than an untagged one.
 */
const capturePhase = (
  text: string | undefined,
  tag: string,
  tries: number
): string | undefined => {
  if (!text) return undefined;
  if (text.includes(tag)) return text;
  if (tries >= PHASE_ATTEMPT_LIMIT && text.trim().length > 40) return text;
  return undefined;
};

// Each turn is one LLM call, so this bounds both run time and spend.
const AGENT_MAX_ITER = Number(process.env.AGENT_MAX_ITER ?? 40);


const parseAgentOutput = (value: unknown): string => {
  // agent-kit's output is an array of messages; the first is the reply.
  const output = (Array.isArray(value) ? value[0] : undefined) as { type?: string; content?: unknown } | undefined;
  if (output?.type !== "text") return "Change";
  return Array.isArray(output.content) ? output.content.join("") : String(output.content ?? "");
};

/**
 * Record a step of the run so the UI can show live progress. Best-effort: a
 * logging failure must never break the actual work.
 */
const logActivity = async (
  projectId: string,
  phase: string,
  label: string,
  detail?: string
) => {
  try {
    // Inngest replays the function body on every step boundary, so the same
    // announcement can be emitted repeatedly. Collapse consecutive duplicates
    // so the feed reads as a sequence of distinct actions.
    const last = await prisma.activityEvent.findFirst({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      select: { phase: true, label: true, detail: true },
    });
    const nextDetail = detail?.slice(0, 500) ?? null;
    if (
      last &&
      last.phase === phase &&
      last.label === label &&
      last.detail === nextDetail
    ) {
      return;
    }

    await prisma.activityEvent.create({
      data: { projectId, phase, label, detail: nextDetail },
    });
  } catch {
    // ignore
  }
};

/**
 * The branch a command creates, if it creates one.
 *
 * `git branch <name>` makes a branch without checking it out, so the branch
 * the user asked for is not HEAD and would never be published. Recording the
 * name lets the push step find it.
 */
const createdBranch = (command: string): string | null => {
  const m =
    /\bgit\s+checkout\s+-b\s+(\S+)/.exec(command) ??
    /\bgit\s+switch\s+-c\s+(\S+)/.exec(command) ??
    // Not -d/-D/--list/--all: those do not create anything.
    /\bgit\s+branch\s+(?!-)(\S+)/.exec(command);
  return m ? m[1].replace(/^["']|["']$/g, "") : null;
};

/**
 * A command that failed because what it would do is already true.
 *
 * "fatal: a branch named 'fruity' already exists" is not a failure of the
 * request - the repository is in exactly the state that was asked for. Read as
 * a plain error it made the agent retry the same command until its turns ran
 * out, and then the run reported that nothing had happened.
 */
const alreadySatisfied = (output: string): boolean =>
  /already exists/i.test(output);

/** Shorten a value for display in the activity feed. */
const brief = (value: string, max = 60) =>
  value.length > max ? value.slice(0, max) + "…" : value;

/**
 * Run a unit of tool work, using an Inngest step when one is available.
 *
 * agent-kit targets Inngest v3; under v4 the same agent/tool step IDs collide
 * across parallel chains and memoized inference gets replayed, which silently
 * loses tool calls. We therefore run the network inside a single step, where
 * nested step tools are unavailable, and tools execute directly.
 */
const withStep = async <T>(
  step: { run: (id: string, fn: () => Promise<T>) => Promise<T> } | undefined,
  id: string,
  fn: () => Promise<T>
): Promise<T> => {
  // Deliberately ignores `step`. Registering tool work as Inngest steps makes
  // agent-kit reuse the same step IDs on every replay; under Inngest v4 the
  // memoized results are replayed instead of the tool actually running, so tool
  // calls silently vanish. Running directly re-executes on replay, which is
  // correct here: the workspace on disk is the source of truth.
  void step;
  void id;
  return fn();
};

/** Format a command result the way the model should see it. */
const formatResult = (r: {
  stdout: string;
  stderr: string;
  exitCode: number;
}) => {
  const parts = [`exit code: ${r.exitCode}`];
  if (r.stdout.trim()) parts.push(`stdout:\n${r.stdout}`);
  if (r.stderr.trim()) parts.push(`stderr:\n${r.stderr}`);
  return parts.join("\n");
};



/**
 * Run one agent task against a project's repository.
 *
 * This deliberately runs OUTSIDE Inngest. agent-kit registers every inference
 * as an Inngest step; under Inngest v4 that yields and replays the function,
 * and because the network's state is in memory it restarts from scratch each
 * time — the loop never converges no matter which model is used. Running it as
 * a plain async task lets agent-kit execute inference and tools directly.
 *
 * Progress is streamed to the ActivityEvent table, and the outcome is written
 * as a Message, so the UI observes the run entirely through the database.
 */
export async function runAgentTask(input: {
  projectId: string;
  value: string;
}) {
  // Stand-in for Inngest's step API: runs each step directly and records it
  // against the run, so an interrupted run says where it stopped.
  const step = recordingSteps();
  const event = { data: input };

    const projectId: string = event.data.projectId;

    // --- Provider config (secret kept out of persisted step output) ---------
    const loadConfig = async () => {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { userId: true },
      });
      const settings = project
        ? await settingsForRun(project.userId)
        : null;
      return resolveProviderConfig(settings, process.env);
    };

    /*
     * The token used to publish the branch. Read outside any step, like the
     * provider key, so it is never serialized into a run's history.
     *
     * Per-user settings first, then the environment, so a single-user install
     * can set GITHUB_TOKEN once and never open the dialog.
     */
    const ownerId = (await prisma.project.findUnique({ where: { id: projectId }, select: { userId: true } }))?.userId ?? null;

    const githubToken = await (async () => {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { userId: true },
      });
      const settings = project
        ? await settingsForRun(project.userId)
        : null;
      return (
        settings?.githubToken?.trim() ||
        process.env.GITHUB_TOKEN?.trim() ||
        null
      );
    })();

    const publicConfig = await step.run("get-model-config", async () => {
      const { apiKey: _secret, ...safe } = await loadConfig();
      return safe;
    });
    const { apiKey } = await loadConfig();
    const model = makeModelFactory({ ...publicConfig, apiKey });
    const { reasoningModel, codingModel, utilityModel } = publicConfig;

    // --- Repository ---------------------------------------------------------
    const repo = await step.run("get-repo", async () => {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { repoUrl: true, baseBranch: true },
      });
      return {
        repoUrl: project?.repoUrl ?? "",
        baseBranch: project?.baseBranch ?? "main",
      };
    });

    if (!repo.repoUrl) {
      await step.run("save-missing-repo", async () => {
        return prisma.message.create({
          data: {
            projectId,
            content:
              "This project has no repository attached. Add a Git repository URL to the project, then try again.",
            role: "ASSISTANT",
            type: "ERROR",
          },
        });
      });
      return { ok: false, reason: "no-repo" };
    }

    await step.run("start-activity", async () => {
      await prisma.activityEvent.deleteMany({ where: { projectId } });
      await logActivity(projectId, "setup", "Preparing the repository");
      return true;
    });

    const workspaceInfo = await step.run("open-workspace", async () => {
      const ws = await openRepoWorkspace({
        projectId,
        repoUrl: repo.repoUrl,
        baseBranch: repo.baseBranch,
      });
      await logActivity(
        projectId,
        "setup",
        "Repository ready",
        `branch ${ws.branch}`
      );
      return { dir: ws.dir, posixDir: ws.posixDir, branch: ws.branch };
    });

    // Re-derive the handle in-process; the clone is reused, not repeated.
    const getWs = async (): Promise<RepoWorkspace> =>
      openRepoWorkspace({
        projectId,
        repoUrl: repo.repoUrl,
        baseBranch: repo.baseBranch,
      });

    const previousMessages = await step.run("get-previous-messages", async () => {
      const formatted: Message[] = [];
      const messages = await prisma.message.findMany({
        where: { projectId },
        orderBy: { createdAt: "desc" },
        take: 6,
      });
      for (const m of messages) {
        formatted.push({
          type: "text",
          role: m.role === "ASSISTANT" ? "assistant" : "user",
          content: m.content,
        });
      }
      return formatted.reverse();
    });

    /*
     * The request goes last, after the previous turns - see conversation.ts.
     * Passing it to run() instead puts it before them, and the agent reads the
     * conversation as if the newest message were the oldest.
     */
    /*
     * A run that stopped to ask the user left its findings behind, so the run
     * that carries on with the answer does not explore the repository again.
     * Consumed once.
     */
    const paused = await (async () => {
      const row = await prisma.project.findUnique({ where: { id: projectId }, select: { pausedState: true } });
      if (!row?.pausedState) return null;
      await prisma.project.update({ where: { id: projectId }, data: { pausedState: null } }).catch(() => {});
      try {
        return JSON.parse(row.pausedState) as { findings?: string };
      } catch {
        return null;
      }
    })();

    const state = createState<AgentState>(
      {
        summary: "",
        edits: 0,
        repoOps: 0,
        exploreTries: 0,
        planTries: 0,
        ...(paused?.findings ? { findings: paused.findings } : {}),
      },
      { messages: conversationMessages(previousMessages, event.data.value) }
    );

    // --- Tools --------------------------------------------------------------

    const listFilesTool = createTool({
      name: "listFiles",
      description:
        "List tracked files in the repository, optionally under a subdirectory. Respects .gitignore.",
      parameters: toolParams({
        path: z
          .string()
          .nullable()
          .describe("Subdirectory, e.g. 'src/api'. null for the whole repo."),
      }),
      handler: async ({ path: sub }, { step }) => {
        return await withStep(step, "listFiles", async () => {
          const ws = await getWs();
          const target = sub ? ` -- ${sh(sub)}` : "";
          await logActivity(projectId, "explore", "Listing files", sub || "repo root");
          const res = await run(ws, `git ls-files${target} | head -400`);
          return res.stdout.trim() || "(no tracked files found)";
        });
      },
    });

    const searchRepoTool = createTool({
      name: "searchRepo",
      description:
        "Search the repository's tracked files for a pattern (regex). Returns file:line matches.",
      parameters: toolParams({
        pattern: z.string(),
        glob: z
          .string()
          .nullable()
          .describe("Pathspec filter, e.g. '*.ts'. null to search everything."),
      }),
      handler: async ({ pattern, glob }, { step }) => {
        return await withStep(step, "searchRepo", async () => {
          const ws = await getWs();
          await logActivity(projectId, "explore", "Searching", brief(pattern));
          const filter = glob ? ` -- ${sh(glob)}` : "";
          const res = await run(
            ws,
            `git grep -n -I --untracked -e ${sh(pattern)}${filter} | head -120`
          );
          return res.stdout.trim() || `No matches for ${pattern}`;
        });
      },
    });

    const readFilesTool = createTool({
      name: "readFiles",
      description:
        "Read one or more files from the repository. Paths are repo-relative.",
      parameters: toolParams({ files: z.array(z.string()) }),
      handler: async ({ files }, { step }) => {
        return await withStep(step, "readFiles", async () => {
          const ws = await getWs();
          await logActivity(
            projectId,
            "explore",
            "Reading files",
            brief(files.join(", "), 90)
          );
          const chunks: string[] = [];
          for (const file of files.slice(0, 8)) {
            try {
              const content = await readRepoFile(ws, file);
              chunks.push(
                `--- ${file} ---\n${truncate(content, 20_000)}`
              );
            } catch (e) {
              chunks.push(`--- ${file} ---\nERROR: ${(e as Error).message}`);
            }
          }
          return chunks.join("\n\n");
        });
      },
    });

    const editFileTool = createTool({
      name: "editFile",
      description:
        "Replace an exact string in an existing file. oldText must appear exactly once — include surrounding context to make it unique. Preferred over writeFile for existing files.",
      parameters: toolParams({
        path: z.string(),
        oldText: z.string(),
        newText: z.string(),
      }),
      handler: async (
        { path: filePath, oldText, newText },
        { step, network }: Tool.Options<AgentState>
      ) => {
        const result = await withStep(step, "editFile", async () => {
          const ws = await getWs();
          let content: string;
          try {
            content = await readRepoFile(ws, filePath);
          } catch {
            // A made-up path for a real file ("src/text.js" for text.js) is
            // pointed at the real one; "use writeFile" only led to a copy.
            const twin = (await sameNamedFiles(ws, filePath).catch(() => []))[0];
            return twin
              ? `ERROR: ${filePath} does not exist, but ${twin} does - that is the file to change. Call editFile again with path "${twin}".`
              : `ERROR: ${filePath} does not exist. Use writeFile to create it.`;
          }

          // Tolerates CRLF files and inserts newText literally (src/lib/text-edit.ts).
          const edit = applyEdit(content, oldText, newText);
          if (!edit.ok && edit.reason === "not-found") {
            return `ERROR: oldText was not found in ${filePath}. Read the file again and copy the exact text, including whitespace.`;
          }
          if (!edit.ok) {
            return `ERROR: oldText appears ${edit.count} times in ${filePath}. Include more surrounding context so it matches exactly once.`;
          }

          await writeRepoFile(ws, filePath, edit.content);
          await logActivity(projectId, "edit", "Edited file", filePath);
          return `OK: updated ${filePath}`;
        });

        if (typeof result === "string" && result.startsWith("OK")) {
          network.state.data.edits = (network.state.data.edits ?? 0) + 1;
        }
        return result;
      },
    });

    const writeFileTool = createTool({
      name: "writeFile",
      description:
        "Create a new file, or fully replace one. Use editFile for targeted changes to existing files.",
      parameters: toolParams({ path: z.string(), content: z.string() }),
      handler: async (
        { path: filePath, content },
        { step, network }: Tool.Options<AgentState>
      ) => {
        const checked = checkFileContent(filePath, content);
        if (checked.error) return checked.error;

        const result = await withStep(step, "writeFile", async () => {
          const ws = await getWs();
          /*
           * A new file named like an existing one is usually the wrong file.
           * Refused once, with the existing path; asking again with the same
           * path goes through, so a deliberate second copy is never blocked.
           */
          const twins = await sameNamedFiles(ws, filePath).catch(() => []);
          const warned = network.state.data.duplicateWarned ?? [];
          if (twins.length && !warned.includes(filePath)) {
            network.state.data.duplicateWarned = [...warned, filePath];
            await logActivity(projectId, "edit", "Stopped a duplicate file", `${filePath} - ${twins[0]} already exists`);
            return (
              `NOT WRITTEN: ${filePath} does not exist, but ${twins.join(", ")} already ${twins.length > 1 ? "exist" : "exists"}. ` +
              `If you meant to change that file, readFile it and use editFile on ${twins[0]}. ` +
              `If you really need a new file at ${filePath}, call writeFile again with the same path.`
            );
          }
          try {
            await writeRepoFile(ws, filePath, checked.content);
            await logActivity(projectId, "edit", "Created file", filePath);
            return `OK: wrote ${filePath}`;
          } catch (e) {
            return `ERROR: ${(e as Error).message}`;
          }
        });

        if (typeof result === "string" && result.startsWith("OK")) {
          network.state.data.edits = (network.state.data.edits ?? 0) + 1;
        }
        return result;
      },
    });

    const runCommandTool = createTool({
      name: "runCommand",
      description:
        "Run a shell command in the repository root. Returns exit code, stdout and stderr. Use for installs, scripts and inspection. Never use it to push, force-push, or otherwise publish.",
      parameters: toolParams({ command: z.string() }),
      handler: async ({ command }, { step, network }: Tool.Options<AgentState>) => {
        return await withStep(step, "runCommand", async () => {
          // Publishing is a user decision, not the agent's.
          if (/\bgit\s+(push|remote\s+add)|gh\s+pr\s+create/.test(command)) {
            return "ERROR: do not push or open pull requests yourself. The branch is committed and pushed automatically once the change is verified.";
          }
          await logActivity(projectId, "edit", "Running command", brief(command, 80));
          const ws = await getWs();
          const res = await run(ws, command);
          const output = `${res.stdout}${res.stderr}`;
          const made = createdBranch(command);
          const satisfied = res.exitCode !== 0 && alreadySatisfied(output);

          /*
           * Not every request is a code change. "Make a branch called chukku",
           * "tag this release", "revert that commit" all leave the working
           * tree byte-identical, and the run used to end with "the agent
           * reported success but changed no files" - which is true, and
           * useless. Count the ones that changed the repository so a git-only
           * request can finish honestly.
           */
          if (
            (res.exitCode === 0 || satisfied) &&
            /\bgit\s+(checkout\s+-b|switch\s+-c|branch|tag|revert|cherry-pick|merge|rebase|reset|stash)\b/.test(
              command
            )
          ) {
            network.state.data.repoOps =
              (network.state.data.repoOps ?? 0) + 1;
          }

          // Remember it either way: a branch that already exists is still the
          // branch the user asked for, and still needs publishing.
          if (made && (res.exitCode === 0 || satisfied)) {
            const seen = network.state.data.createdBranches ?? [];
            if (!seen.includes(made)) {
              network.state.data.createdBranches = [...seen, made];
            }
          }

          if (satisfied) {
            return (
              `${formatResult(res)}\n\n` +
              `Note: this failed only because it is already done — the ` +
              `repository is in the state you asked for. Treat it as ` +
              `complete, do not run it again, and move on.`
            );
          }

          return formatResult(res);
        });
      },
    });

    /**
     * Run whatever this repository uses to check itself.
     *
     * Shared by runChecks and verifyIntegration: resolving a merge
     * conflict can easily break the tests, so the final gate has to be
     * able to re-run them rather than trust an earlier green.
     */
    const runRepoChecks = async (
      ws: RepoWorkspace,
      command?: string
    ): Promise<{ passed: boolean; report: string }> => {
      const commands = command ? [command] : await detectCheckCommands(ws);

      if (!commands.length) {
        return {
          passed: true,
          report:
            "No test/lint/build commands were found in this repository, so " +
            "there is nothing to run. Make sure your change is correct by " +
            "reading the code carefully.",
        };
      }

      const outcomes = await runCheckCommands(ws, commands);

      /*
       * A check that was already failing is not this change's fault.
       *
       * The repository being worked on had a lint config a newer ESLint
       * refuses to load - broken before anyone touched it - and every change
       * was rejected with "the repository's checks are failing after the
       * change". Blaming an agent for a repository's own state burns its
       * remaining turns fixing something it did not break, then fails the run
       * for it anyway.
       */
      const baseline = (await readBaseline(ws)) ?? {};
      // ...unless making those checks pass is what was asked for.
      const { passed, report } = summariseChecks(outcomes, baseline, {
        taskIsToFixChecks: asksToFixChecks(event.data.value),
      });
      return { passed, report };
    };

    const runChecksTool = createTool({
      name: "runChecks",
      description:
        "Run the repository's own tests/lint/build. Call this before finishing and fix anything it reports.",
      parameters: toolParams({
        command: z
          .string()
          .nullable()
          .describe("Override the auto-detected command, or null to detect it"),
      }),
      handler: async (
        { command },
        { step, network }: Tool.Options<AgentState>
      ) => {
        const outcome = await withStep<{ passed: boolean; report: string }>(
          step,
          "runChecks",
          async () => {
          return await runRepoChecks(await getWs(), command ?? undefined);
        });

        if (outcome) {
          network.state.data.checksPassed = outcome.passed;
          network.state.data.checksOutput = outcome.report;
          await logActivity(
            projectId,
            "verify",
            outcome.passed ? "Checks passed" : "Checks failed",
            outcome.passed ? undefined : "fixing the failures"
          );
        }
        return outcome?.report ?? "runChecks produced no output.";
      },
    });

    /*
     * The last gate before a branch is handed over.
     *
     * The repository's own tests answer "does the code work". None of them
     * answer "can this be merged" - a run could finish green having left
     * conflict markers in a file, an interrupted rebase in .git, or a change
     * that passes locally and conflicts with the base branch the moment
     * anyone tries to land it. runIntegrationChecks answers that
     * deterministically; this tool hands the answer to an agent that can act
     * on it, and re-runs the repo's checks too, since resolving a conflict
     * can easily break them.
     */
    const verifyIntegrationTool = createTool({
      name: "verifyIntegration",
      description:
        "Check the branch is mergeable: no conflict markers, no unmerged paths, nothing half-applied, merges cleanly into the base branch, and the repository's own checks still pass. Call this before finishing.",
      parameters: toolParams({}),
      handler: async (_args, { step, network }: Tool.Options<AgentState>) => {
        const outcome = await withStep<{ passed: boolean; report: string }>(
          step,
          "verifyIntegration",
          async () => {
            await logActivity(projectId, "verify", "Checking the branch merges");
            const ws = await getWs();
            const integration = await runIntegrationChecks(ws);
            const checks = await runRepoChecks(ws);

            return {
              passed: integration.passed && checks.passed,
              report: [integration.report, checks.report].join("\n\n"),
            };
          }
        );

        if (outcome) {
          const d = network.state.data;
          d.integrationPassed = outcome.passed;
          d.integrationOutput = outcome.report;
          // A conflict fix can break the tests, so keep these in step.
          d.checksPassed = outcome.passed ? true : d.checksPassed;
          await logActivity(
            projectId,
            "verify",
            outcome.passed ? "Branch is mergeable" : "Branch is not mergeable",
            outcome.passed ? undefined : "fixing it"
          );
        }
        return outcome?.report ?? "verifyIntegration produced no output.";
      },
    });

    /*
     * Measure the repository's own checks before any agent runs.
     *
     * Only happens once per checkout, on a clean tree, and the result is
     * stored inside .git. It costs one extra run of the test suite on a fresh
     * clone and saves every change after that from being blamed for a failure
     * that was already there.
     */
    const baselineChecks = async () => {
      const ws = await getWs();
      if (await readBaseline(ws)) return;

      await logActivity(
        projectId,
        "explore",
        "Checking the repository's starting state"
      );
      const result = await ensureBaseline(ws);
      if (!result) return;

      const broken = Object.entries(result)
        .filter(([, ok]) => !ok)
        .map(([cmd]) => cmd);
      if (broken.length) {
        await logActivity(
          projectId,
          "explore",
          "Some checks already fail",
          broken.join(", ")
        );
      }
    };

    // --- Agents -------------------------------------------------------------

    /*
     * The run's harness (src/agent/harness.ts): traced tools, cut results,
     * repeat reminders, history fitted to the window - and, re-read on every
     * turn, the lessons from earlier runs and the repository's own AGENTS.md /
     * CLAUDE.md / CONTRIBUTING.md (src/lib/repo-instructions.ts).
     */
    const lessonsText = ownerId
      ? await lessonsPromptFor({ userId: ownerId, model: codingModel, repoUrl: repo.repoUrl, projectId })
      : "";
    const harness = createRunHarness({
      projectId,
      extraSystem: () => [repoInstructionsBlock(workspaceInfo.dir), lessonsText].filter(Boolean).join("\n\n"),
      // The planner writes the checklist, the editor keeps it.
      checklist: { keepers: ["plan-agent", "edit-agent"], planners: ["plan-agent"] },
      /*
       * An editor that has said it is done while nothing has changed is told
       * so, plainly. Pixe Bench: qwen2.5-coder:7b described the edit and
       * printed <task_summary> fourteen times without one tool call, and the
       * generic "carry on" never said why its summary kept being refused.
       */
      continueTurn: async (agentName, network) => {
        const d = network?.state.data as AgentState | undefined;
        if (agentName !== "edit-agent" || !d) return undefined;
        if ((d.edits ?? 0) > 0 || (d.repoOps ?? 0) > 0) {
          // Changed, but the checks fail: say so, with what they printed.
          if (d.checksPassed !== false) return undefined;
          return (
            "The repository's checks fail with your change, so the task is not done. Fix the code with editFile " +
            "(read the file first if you are unsure what it contains now), run the checks again, and only write " +
            "<task_summary> once they pass. What the checks printed:\n\n" +
            truncate(d.checksOutput ?? "(no output)", 2500)
          );
        }
        /*
         * The files the plan names, as they are now. Phase scoping hides the
         * explorer's reads from the editor, so it starts blind and must call
         * readFiles first - the step small models skip. With the text in
         * front of it, the next move is simply editFile.
         */
        const named = filesNamedIn(`${d.plan ?? ""}\n${d.findings ?? ""}`);
        const shown: string[] = [];
        let budget = 6_000;
        const ws = await getWs().catch(() => null);
        const seen = new Set<string>();
        for (const f of named) {
          if (!ws || shown.length >= 4 || budget <= 0) break;
          /*
           * A path the plan made up ("src/utils/text.js" for a root text.js -
           * Pixe Bench, repo-feature) is resolved to the real file with that
           * name, and the editor is told, instead of showing it nothing.
           */
          let real = f;
          let text = await readRepoFile(ws, f).catch(() => null);
          if (text === null) {
            const twin = (await sameNamedFiles(ws, f).catch(() => []))[0];
            if (twin) {
              real = twin;
              text = await readRepoFile(ws, twin).catch(() => null);
            }
          }
          if (text === null || text.length > budget || seen.has(real)) continue;
          seen.add(real);
          budget -= text.length;
          shown.push(real === f ? `--- ${f} ---\n${text}` : `--- ${real} (${f} does not exist; this is the file) ---\n${text}`);
        }
        return (
          "Nothing in the repository has changed yet - no file has been edited, and a <task_summary> written " +
          "before a change is refused. Describing a change does not make it: call editFile (or writeFile for a " +
          "new file) now with the actual change, then run the checks, and only then write <task_summary>." +
          (shown.length ? `\n\nThe files your plan names, as they are now:\n\n${shown.join("\n\n")}` : "")
        );
      },
    });
    const askUserTools = questionsAllowed() ? [createAskUserTool<AgentState>()] : [];

    const exploreAgent = createAgent<AgentState>({
      name: "explore-agent",
      description: "Understands the repository before anything is changed",
      system: EXPLORE_PROMPT,
      model: model(reasoningModel, 0.2),
      tools: [listFilesTool, searchRepoTool, readFilesTool, runCommandTool],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.exploreTries = (d.exploreTries ?? 0) + 1;
            d.findings = capturePhase(text, "<findings>", d.exploreTries) ?? d.findings;
          }
          return result;
        },
      },
    });

    const planAgent = createAgent<AgentState>({
      name: "plan-agent",
      description: "Turns the findings into a concrete change plan",
      system: PLAN_PROMPT,
      model: model(reasoningModel, 0.3),
      // The planner keeps the read-only tools. It does not need them to plan,
      // but the conversation already contains explore-phase tool calls and the
      // model will try to reuse them; without these it requests a tool that
      // does not exist and the provider rejects the whole turn.
      // Read-only tools to check a detail, and askUser for a decision only the
      // user can make. A call to a tool this step does not offer is dropped
      // with a note by the throttle (src/lib/tool-json.ts), so it no longer
      // needs to carry the explorer's tools just in case.
      tools: [searchRepoTool, readFilesTool, ...askUserTools],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.planTries = (d.planTries ?? 0) + 1;
            d.plan = capturePhase(text, "<plan>", d.planTries) ?? d.plan;
          }
          return result;
        },
      },
    });

    const editAgent = createAgent<AgentState>({
      name: "edit-agent",
      description: "Applies the plan and makes the repository's checks pass",
      system: EDIT_PROMPT,
      model: model(codingModel, 0.1),
      tools: [
        listFilesTool,
        searchRepoTool,
        readFilesTool,
        editFileTool,
        writeFileTool,
        runCommandTool,
        runChecksTool,
      ],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            network.state.data.editTries =
              (network.state.data.editTries ?? 0) + 1;
            if (text && text.includes("<task_summary>")) {
              network.state.data.summary = text;
              /*
               * "Done" with changes made but no check run: the harness runs
               * the checks itself rather than take the model's word. Pixe
               * Bench: qwen2.5-coder:7b replaced shout() with capitalize(),
               * declared success without testing, and the branch went on to
               * integration with the tests failing.
               */
              const d = network.state.data;
              const changed = (d.edits ?? 0) > 0 || (d.repoOps ?? 0) > 0;
              if (changed && d.checksPassed === undefined) {
                const outcome = await runRepoChecks(await getWs()).catch(() => null);
                if (outcome) {
                  d.checksPassed = outcome.passed;
                  d.checksOutput = outcome.report;
                  await logActivity(
                    projectId,
                    "verify",
                    outcome.passed ? "Checks passed" : "Checks failed",
                    outcome.passed ? "run by Pixe after the agent said it was done" : "the agent said it was done; fixing the failures",
                  );
                }
              }
            }
          }
          return result;
        },
      },
    });

    /*
     * Integration engineer: the last agent before a human sees the branch.
     *
     * The edit agent's job ends at "the code works". This one's begins at
     * "the branch can be landed" - conflict markers, unmerged paths, an
     * interrupted rebase, and whether the change still merges into the base
     * branch now that the base has moved. Those are different skills and a
     * different prompt, and folding them into the editor meant they were
     * simply never done.
     */
    const integrationAgent = createAgent<AgentState>({
      name: "integration-agent",
      description: "Confirms the branch is mergeable and fixes it if not",
      system: INTEGRATION_PROMPT,
      model: model(reasoningModel, 0.15),
      tools: [
        readFilesTool,
        searchRepoTool,
        editFileTool,
        writeFileTool,
        runCommandTool,
        verifyIntegrationTool,
      ],
      lifecycle: {
        onResponse: async ({ result, network }) => {
          const text = lastAssistantTextMessageContent(result);
          if (network) {
            const d = network.state.data;
            d.integrationTries = (d.integrationTries ?? 0) + 1;
            if (text && text.includes("<integration_approved>")) {
              // Advisory only - the real gate is verifyIntegration's own
              // verdict, checked in the router below.
              d.integrationOutput = text;
            }
          }
          return result;
        },
      },
    });

    const announced = new Set<string>();

    let turn = 0;

    for (const a of [exploreAgent, planAgent, editAgent, integrationAgent]) harness.harnessAgent(a);

    const network = createNetwork<AgentState>({
      name: "repo-agent-network",
      agents: [exploreAgent, planAgent, editAgent, integrationAgent],
      maxIter: AGENT_MAX_ITER,
      defaultState: state,
      router: async ({ network }) => {
        // Checked before anything else, so a stop ends the run at this turn
        // rather than after one more model call.
        if (isCancelled(projectId)) return;

        // The router runs once per turn, so it is where a turn is countable.
        turn += 1;
        await recordProgress(input.projectId, turn, AGENT_MAX_ITER);

        const d = network.state.data;

        // The planner asked the user something: nothing more to do until they answer.
        if (d.question) return;

        // The editor says it is done, with checklist items still open: back
        // to it with them named, at most twice (src/agent/checklist.ts).
        if (d.summary && d.checksPassed !== false && shouldSendBack(d)) {
          d.summary = "";
          await logActivity(projectId, "edit", "Checklist items still open", pendingItems(d.checklist).map((i) => i.task).join(", "));
        }

        // Announce a phase the first time the router selects it.
        const announce = async (phase: string, label: string) => {
          if (announced.has(phase)) return;
          announced.add(phase);
          await logActivity(projectId, phase, label);
        };

        switch (chooseRepoPhase(d)) {
          case "explore":
            await announce("explore", "Exploring the codebase");
            return exploreAgent;
          case "plan":
            await announce("plan", "Planning the change");
            return planAgent;
          case "edit":
            await announce("edit", "Making the changes");
            return editAgent;
          case "integrate":
            await announce("integrate", "Checking the branch is mergeable");
            return integrationAgent;
          default:
            return;
        }
      },
    });

    // A provider failure (out of credits, bad key, rate limit) throws out of the
    // network. Catch it so the user gets a readable message instead of a run
    // that dies silently and a UI that spins forever.
    let result;
    try {
      // Run the whole network inside ONE durable step. Nested step tools are
      // unavailable in here, so agent-kit executes inference and tools directly
      // instead of registering colliding step IDs — which under Inngest v4 was
      // replaying memoized inference and silently dropping every tool call.
      await baselineChecks();
      result = await network.run(CONVERSATION_INPUT, { state });
    } catch (e) {
      const raw = (e as Error)?.message ?? String(e);
      // A field on the error, not a pattern in its text - see provider-error.ts.
      const status = statusOf(e);
      const explain =
        status === "402"
          ? "Your model provider rejected the request: out of credits (402). Top up the provider, or switch to a local Ollama model in Settings, which is free."
          : status === "401" || status === "403"
            ? "Your model provider rejected the API key (" +
              status +
              "). Check the key in Settings."
            : status === "429"
              ? "The model provider rate-limited the request (429). Retry shortly, or choose a different model in Settings."
              : `The model provider failed: ${raw}`;

      await step.run("save-provider-error", async () => {
        return prisma.message.create({
          data: { projectId, content: explain, role: "ASSISTANT", type: "ERROR" },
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
    if (isCancelled(projectId)) {
      clearCancel(projectId);
      await logActivity(projectId, "done", "Stopped");
      await step.run("save-cancelled", async () =>
        prisma.message.create({
          data: {
            projectId,
            content:
              "Stopped. Anything the agent had already changed is still in " +
              "the workspace, uncommitted — send another message to carry on.",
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
     * The planner stopped to ask. The question is the reply and nothing is
     * committed; the findings are kept for the run that gets the answer.
     */
    const asked = result?.state.data.question;
    if (asked) {
      await logActivity(projectId, "done", "Waiting for your answer");
      const findings = result?.state.data.findings;
      await prisma.project
        .update({ where: { id: projectId }, data: { pausedState: findings ? JSON.stringify({ findings }) : null } })
        .catch(() => {});
      await prisma.message.create({
        data: { projectId, role: "ASSISTANT", type: "QUESTION", content: formatQuestion(asked.text, asked.options) },
      });
      return { ok: true, reason: "question" };
    }

    // --- Collect the change -------------------------------------------------
    const change = await step.run("collect-change", async () => {
      const ws = await getWs();
      const diff = await getDiff(ws);
      const files = await getChangedFileContents(ws);

      // The branch the work is actually on. The agent may have created its
      // own, and reporting ours would point the user at the wrong place.
      const head = await run(ws, `git rev-parse --abbrev-ref HEAD`);

      return {
        diff: truncate(diff, 60_000),
        files,
        fileCount: Object.keys(files).length,
        branch: head.stdout.trim() || ws.branch,
      };
    });

    // Report the furthest phase reached, so a failure says something useful.
    const lastPhase = await (async () => {
      try {
        const e = await prisma.activityEvent.findFirst({
          where: { projectId },
          orderBy: { createdAt: "desc" },
          select: { phase: true },
        });
        return e?.phase ?? "explore";
      } catch {
        return "explore";
      }
    })();

    const summary = result.state.data.summary;
    const checksPassed = result.state.data.checksPassed;
    const checksOutput = result.state.data.checksOutput ?? "";

    /*
     * Re-run the mergeability check here rather than trusting the agent's
     * word for it, exactly as the website pipeline re-verifies its build. An
     * agent that ran out of turns mid-fix would otherwise hand over a branch
     * with conflict markers in it and call the run a success.
     */
    const integration = await step.run("final-integration-check", async () => {
      try {
        return await runIntegrationChecks(await getWs());
      } catch (e) {
        return {
          passed: false,
          report: `Could not check the branch: ${(e as Error)?.message}`,
          mergeUntested: true,
        };
      }
    });

    const repoOps = result.state.data.repoOps ?? 0;

    /*
     * The same structured, persisted report the website pipeline produces -
     * from the repository's own checks, re-run here rather than taken from
     * the agent's last call, with its own package manager, and with checks
     * that were failing before the change reported but not blamed on it.
     */
    await step.run("record-verification", async () => {
      try {
        const ws = await getWs();
        const startedAt = new Date();
        const qualityRunId = await startQualityRun(projectId, "build", await currentGeneration(projectId));
        const commands = await detectCheckCommands(ws);
        const outcomes = commands.length ? await runCheckCommands(ws, commands) : [];
        const { fallback } = await detectPackageManager(ws);
        const report = buildReport({
          runId: qualityRunId ?? "repo",
          projectId,
          mode: "full",
          startedAt,
          checks: repoChecksToResults({
            outcomes,
            baseline: (await readBaseline(ws)) ?? {},
            integration,
            changed: { files: change.fileCount, repoOps },
            packageManagerNote: fallback,
          }),
        });
        await completeQualityRun(qualityRunId, report);
        await logActivity(projectId, "verify", `Verification: ${report.outcome.replace(/_/g, " ")}`, `${report.summary.passed} passed, ${report.summary.failed} failed`);
      } catch (e) {
        console.warn("[repo] could not record verification:", (e as Error)?.message);
      }
      return true;
    });

    const isError =
      !summary ||
      (change.fileCount === 0 && repoOps === 0) ||
      checksPassed === false ||
      !integration.passed;

    const errorMessage = !summary
      ? `The agent reached the "${lastPhase}" stage and stopped without saying it had finished` +
        (change.fileCount === 0 && repoOps === 0
          ? ", and changed nothing."
          : change.fileCount === 0
            ? ` (it ran ${repoOps} git operation(s) but changed no files).`
            : ` (it changed ${change.fileCount} file(s)).`) +
        " The step-by-step trace above shows how far it got." +
        " Editing an existing repository is demanding; small models often read the" +
        " code but fail to produce a valid edit. Try a larger model in Settings."
      : change.fileCount === 0 && repoOps === 0
        ? "The agent reported success but changed nothing in the repository — " +
          "no files were edited and no git operation was performed."
        : !integration.passed
          ? "The change is made, but the branch cannot be merged as it " +
            "stands:\n\n" +
            truncate(integration.report, 1_500)
          : "The repository's checks are failing after the change:\n\n" +
            truncate(checksOutput, 1_500);

    const titleGenerator = createAgent({
      name: "title-generator",
      description: "Names the change",
      system: TITLE_PROMPT,
      model: model(utilityModel, 0.2, 1024),
    });
    const responseGenerator = createAgent({
      name: "response-generator",
      description: "Writes the hand-off message",
      system: RESPONSE_PROMPT,
      model: model(utilityModel, 0.5, 1024),
    });

    const { output: titleOutput } = await titleGenerator.run(summary || "Change");
    const { output: responseOutput } = await responseGenerator.run(
      summary || "Change"
    );

    /*
     * Commit the verified change, then publish the branch.
     *
     * Only on success: a branch that does not build, or that cannot be merged,
     * is worse than no branch at all, so a failed run stays local where it can
     * be retried. Nothing is ever pushed to the base branch and nothing is ever
     * force-pushed - see pushBranch.
     */
    const commit = await step.run("commit-change", async () => {
      if (isError) {
        return {
          committed: false,
          sha: null as string | null,
          pushed: false,
          pushedBranches: [] as string[],
          compareUrl: null as string | null,
          pushDetail: "",
        };
      }

      const ws = await getWs();
      const title = parseAgentOutput(titleOutput);
      const body = (summary || "").replace(/<\/?task_summary>/g, "").trim();
      const res = await commitAll(ws, `${title}

${body}`.trim());
      if (res.committed) {
        await logActivity(projectId, "done", "Committed", `${res.sha} on ${change.branch}`);
      }

      /*
       * Nothing left to commit does not mean nothing to push.
       *
       * Asked to "make a branch and add a file", the agent did exactly that
       * and committed it itself - so our commit found a clean tree, and the
       * push was skipped for a branch that had a commit sitting on it. What
       * matters is whether the branch is ahead of its base, not who made the
       * commit.
       */
      const ahead = await commitsAhead(ws);

      /*
       * A branch the run created counts as something to publish even when the
       * checked-out branch is untouched. `git branch fruity` leaves HEAD where
       * it was, so committed=false and ahead=0 - and the branch the user asked
       * for sat on the machine while the run reported success.
       */
      const madeBranches = (result.state.data.createdBranches ?? []).filter(
        (b) => b && b !== ws.baseBranch
      );

      if (!res.committed && ahead === 0 && madeBranches.length === 0) {
        return {
          committed: false,
          sha: res.sha,
          pushed: false,
          pushedBranches: [] as string[],
          compareUrl: null,
          pushDetail: "",
        };
      }

      /*
       * Every branch this run is responsible for.
       *
       * The checked-out one carries any file changes; a branch made with
       * `git branch x` is never checked out, so without this the thing the
       * user actually asked for never leaves the machine.
       */
      const targets = [
        // Only worth pushing the checked-out branch if it actually has work.
        ...(res.committed || ahead > 0 ? [change.branch] : []),
        ...madeBranches,
      ].filter((b, i, all) => b && b !== ws.baseBranch && all.indexOf(b) === i);

      const pushes: { target: string; pushed: boolean; compareUrl: string | null; detail: string }[] = [];
      for (const target of targets) {
        await logActivity(projectId, "done", "Pushing the branch", target);
        const push = await pushBranch(ws, githubToken, target);
        await logActivity(
          projectId,
          "done",
          push.pushed ? "Pushed" : "Not pushed",
          `${target}: ${push.detail}`
        );
        pushes.push({ target, ...push });
      }

      const landed = pushes.filter((p) => p.pushed);

      return {
        committed: res.committed || ahead > 0,
        sha: res.sha,
        pushed: landed.length > 0,
        pushedBranches: landed.map((p) => p.target),
        compareUrl: landed[0]?.compareUrl ?? null,
        pushDetail: pushes.map((p) => p.detail).join(" "),
      };
    });

    await step.run("finish-activity", async () => {
      await logActivity(
        projectId,
        "done",
        isError ? "Finished with problems" : "Done",
        isError ? undefined : `${change.fileCount} file(s) changed`
      );
      return true;
    });

    await step.run("save-result", async () => {
      if (isError) {
        return prisma.message.create({
          data: {
            projectId,
            content: errorMessage,
            role: "ASSISTANT",
            type: "ERROR",
          },
        });
      }

      /*
       * The hand-off line. Where the work ended up is the first thing anyone
       * wants after a successful run, and a compare link turns it into one
       * click rather than a trip to GitHub to find the branch.
       */
      const handoff = commit.pushed
        ? `\n\nPushed ${commit.pushedBranches
            .map((b) => `\`${b}\``)
            .join(" and ")}` +
          (commit.compareUrl ? `. [Open a pull request](${commit.compareUrl})` : ".")
        : commit.committed
          ? `\n\nCommitted to \`${change.branch}\` locally. ${commit.pushDetail}`
          : "";

      return prisma.message.create({
        data: {
          projectId,
          content: parseAgentOutput(responseOutput) + handoff,
          role: "ASSISTANT",
          type: "RESULT",
          fragment: {
            create: {
              title: parseAgentOutput(titleOutput),
              files: change.files,
              diff: change.diff,
              branch: change.branch,
              commitSha: commit.sha,
              // What actually reached the remote - the head a pull request
              // would be opened from. Null when nothing was pushed.
              pushedBranch: commit.pushedBranches[0] ?? null,
              checksPassed: checksPassed ?? null,
              checksOutput: truncate(
                [checksOutput, integration.report].filter(Boolean).join(
                  "\n\n"
                ),
                20_000
              ),
            },
          },
        },
      });
    });

    return {
      branch: change.branch,
      commit: commit.sha,
      files: change.fileCount,
      checksPassed,
      workspace: workspaceInfo.dir,
    };
}
