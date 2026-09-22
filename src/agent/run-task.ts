import {
  anthropic,
  openai,
  createAgent,
  createTool,
  createNetwork,
  Tool,
  type Message,
  createState,
} from "@inngest/agent-kit";
import { z } from "zod";

import { lastAssistantTextMessageContent } from "@/inngest/utils";
import {
  getChangedFileContents,
  getDiff,
  commitAll,
  openRepoWorkspace,
  readRepoFile,
  resolveInRepo,
  run,
  truncate,
  writeRepoFile,
  type RepoWorkspace,
} from "@/inngest/repo-workspace";
import {
  EDIT_PROMPT,
  EXPLORE_PROMPT,
  PLAN_PROMPT,
  RESPONSE_PROMPT,
  TITLE_PROMPT,
} from "@/prompt";
import prisma from "@/lib/db";
import { checkFileContent } from "@/lib/file-content";
import {
  resolveProviderConfig,
  type ResolvedProviderConfig,
} from "@/lib/providers";
import fs from "node:fs/promises";

interface AgentState {
  findings?: string;
  plan?: string;
  summary: string;
  checksPassed?: boolean;
  checksOutput?: string;
  edits: number;
  // Per-phase attempt counters. A phase whose agent never emits its sentinel
  // tag would otherwise be re-selected by the router forever and consume the
  // entire iteration budget, so each phase gives up and moves on.
  exploreTries: number;
  planTries: number;
}

/** After this many attempts, accept an agent's raw output for its phase. */
const PHASE_ATTEMPT_LIMIT = 2;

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
const AGENT_MAX_ITER = Number(process.env.AGENT_MAX_ITER ?? 20);

type OpenAiParams = NonNullable<Parameters<typeof openai>[0]["defaultParameters"]>;

const makeModelFactory = (config: ResolvedProviderConfig) => {
  return (
    modelId: string = config.codingModel,
    temperature = 0.1,
    maxTokens = 8192,
  ) =>
    config.provider === "anthropic"
      ? anthropic({
          model: modelId,
          apiKey: config.apiKey || undefined,
          defaultParameters: { max_tokens: maxTokens, temperature },
        })
      : openai({
          model: modelId,
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          defaultParameters: {
            temperature,
            max_tokens: maxTokens,
          } as unknown as OpenAiParams,
        });
};

const parseAgentOutput = (value: Message) => {
  const output = (value as any)[0];
  if (output?.type !== "text") return "Change";
  return Array.isArray(output.content)
    ? output.content.map((txt: any) => txt).join("")
    : output.content;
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
  // Stand-in for Inngest's step API so the pipeline body is unchanged.
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn(),
  };
  const event = { data: input };

    const projectId: string = event.data.projectId;

    // --- Provider config (secret kept out of persisted step output) ---------
    const loadConfig = async () => {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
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

    const state = createState<AgentState>(
      { summary: "", edits: 0, exploreTries: 0, planTries: 0 },
      { messages: previousMessages }
    );

    // --- Tools --------------------------------------------------------------

    const listFilesTool = createTool({
      name: "listFiles",
      description:
        "List tracked files in the repository, optionally under a subdirectory. Respects .gitignore.",
      parameters: z.object({
        path: z.string().optional().describe("Subdirectory, e.g. 'src/api'"),
      }),
      handler: async ({ path: sub }, { step }) => {
        return await withStep(step, "listFiles", async () => {
          const ws = await getWs();
          const target = sub ? ` -- ${JSON.stringify(sub)}` : "";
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
      parameters: z.object({
        pattern: z.string(),
        glob: z
          .string()
          .optional()
          .describe("Optional pathspec filter, e.g. '*.ts'"),
      }),
      handler: async ({ pattern, glob }, { step }) => {
        return await withStep(step, "searchRepo", async () => {
          const ws = await getWs();
          await logActivity(projectId, "explore", "Searching", brief(pattern));
          const filter = glob ? ` -- ${JSON.stringify(glob)}` : "";
          const res = await run(
            ws,
            `git grep -n -I --untracked -e ${JSON.stringify(pattern)}${filter} | head -120`
          );
          return res.stdout.trim() || `No matches for ${pattern}`;
        });
      },
    });

    const readFilesTool = createTool({
      name: "readFiles",
      description:
        "Read one or more files from the repository. Paths are repo-relative.",
      parameters: z.object({ files: z.array(z.string()) }),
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
      parameters: z.object({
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
            return `ERROR: ${filePath} does not exist. Use writeFile to create it.`;
          }

          const occurrences = content.split(oldText).length - 1;
          if (occurrences === 0) {
            return `ERROR: oldText was not found in ${filePath}. Read the file again and copy the exact text, including whitespace.`;
          }
          if (occurrences > 1) {
            return `ERROR: oldText appears ${occurrences} times in ${filePath}. Include more surrounding context so it matches exactly once.`;
          }

          await writeRepoFile(ws, filePath, content.replace(oldText, newText));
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
      parameters: z.object({ path: z.string(), content: z.string() }),
      handler: async (
        { path: filePath, content },
        { step, network }: Tool.Options<AgentState>
      ) => {
        const checked = checkFileContent(filePath, content);
        if (checked.error) return checked.error;

        const result = await withStep(step, "writeFile", async () => {
          const ws = await getWs();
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
      parameters: z.object({ command: z.string() }),
      handler: async ({ command }, { step }) => {
        return await withStep(step, "runCommand", async () => {
          // Publishing is a user decision, not the agent's.
          if (/\bgit\s+(push|remote\s+add)|gh\s+pr\s+create/.test(command)) {
            return "ERROR: pushing or opening pull requests is not allowed. Leave the change on the local branch; the user publishes it.";
          }
          await logActivity(projectId, "edit", "Running command", brief(command, 80));
          const ws = await getWs();
          return formatResult(await run(ws, command));
        });
      },
    });

    const runChecksTool = createTool({
      name: "runChecks",
      description:
        "Run the repository's own tests/lint/build. Call this before finishing and fix anything it reports.",
      parameters: z.object({
        command: z
          .string()
          .optional()
          .describe("Override the auto-detected command"),
      }),
      handler: async (
        { command },
        { step, network }: Tool.Options<AgentState>
      ) => {
        const outcome = await withStep<{ passed: boolean; report: string }>(
          step,
          "runChecks",
          async () => {
          const ws = await getWs();

          const commands: string[] = [];
          if (command) {
            commands.push(command);
          } else {
            try {
              const pkg = JSON.parse(await readRepoFile(ws, "package.json"));
              const scripts: Record<string, string> = pkg.scripts ?? {};
              if (scripts.test && !/no test specified/i.test(scripts.test)) {
                commands.push("npm test --silent");
              }
              if (scripts.lint) commands.push("npm run lint --silent");
              if (scripts.typecheck) commands.push("npm run typecheck --silent");
              if (!commands.length && scripts.build) {
                commands.push("npm run build --silent");
              }
            } catch {
              // not a node project
            }

            if (!commands.length) {
              const hasPy = await Promise.all(
                ["pyproject.toml", "pytest.ini", "tox.ini", "setup.cfg"].map(
                  (f) =>
                    fs
                      .access(resolveInRepo(ws, f))
                      .then(() => true)
                      .catch(() => false)
                )
              );
              if (hasPy.some(Boolean)) commands.push("pytest -q");
            }
          }

          if (!commands.length) {
            return {
              passed: true,
              report:
                "No test/lint/build commands were found in this repository, so there is nothing to run. Make sure your change is correct by reading the code carefully.",
            };
          }

          // Node projects need dependencies before their scripts will run.
          if (commands.some((c) => c.startsWith("npm"))) {
            const installed = await fs
              .access(resolveInRepo(ws, "node_modules"))
              .then(() => true)
              .catch(() => false);
            if (!installed) {
              const lock = await fs
                .access(resolveInRepo(ws, "package-lock.json"))
                .then(() => true)
                .catch(() => false);
              await run(ws, lock ? "npm ci" : "npm install", {
                timeoutMs: 600_000,
              });
            }
          }

          const sections: string[] = [];
          let passed = true;
          for (const cmd of commands) {
            const res = await run(ws, cmd, { timeoutMs: 600_000 });
            if (res.exitCode !== 0) passed = false;
            sections.push(`$ ${cmd}\n${formatResult(res)}`);
          }

          return {
            passed,
            report:
              (passed ? "CHECKS PASSED\n\n" : "CHECKS FAILED\n\n") +
              truncate(sections.join("\n\n"), 8_000),
          };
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

    // --- Agents -------------------------------------------------------------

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
      tools: [listFilesTool, searchRepoTool, readFilesTool],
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
          if (text && network && text.includes("<task_summary>")) {
            network.state.data.summary = text;
          }
          return result;
        },
      },
    });

    const announced = new Set<string>();

    const network = createNetwork<AgentState>({
      name: "repo-agent-network",
      agents: [exploreAgent, planAgent, editAgent],
      maxIter: AGENT_MAX_ITER,
      defaultState: state,
      router: async ({ network }) => {
        const d = network.state.data;

        // Announce a phase the first time the router selects it.
        const announce = async (phase: string, label: string) => {
          if (announced.has(phase)) return;
          announced.add(phase);
          await logActivity(projectId, phase, label);
        };

        // Give up on a phase once it has had its attempts, so a model that
        // never emits the sentinel tag cannot consume the whole budget.
        if (!d.findings && (d.exploreTries ?? 0) < PHASE_ATTEMPT_LIMIT) {
          await announce("explore", "Exploring the codebase");
          return exploreAgent;
        }
        if (!d.plan && (d.planTries ?? 0) < PHASE_ATTEMPT_LIMIT) {
          await announce("plan", "Planning the change");
          return planAgent;
        }

        // A summary only counts once the repo's own checks are green and
        // something was actually changed.
        if (!d.summary) {
          await announce("edit", "Making the changes");
          return editAgent;
        }
        if (d.checksPassed === false) return editAgent;
        if ((d.edits ?? 0) === 0) return editAgent;

        return;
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
      result = await network.run(event.data.value, { state });
    } catch (e) {
      const raw = (e as Error)?.message ?? String(e);
      const status = /status code:\s*(\d+)/.exec(raw)?.[1];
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

    // --- Collect the change -------------------------------------------------
    const change = await step.run("collect-change", async () => {
      const ws = await getWs();
      const diff = await getDiff(ws);
      const files = await getChangedFileContents(ws);
      return {
        diff: truncate(diff, 60_000),
        files,
        fileCount: Object.keys(files).length,
        branch: ws.branch,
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

    const isError = !summary || change.fileCount === 0 || checksPassed === false;

    const errorMessage = !summary
      ? `The agent reached the "${lastPhase}" stage but stopped after ${AGENT_MAX_ITER} turns without finishing` +
        (change.fileCount === 0
          ? " and changed no files."
          : ` (it changed ${change.fileCount} file(s)).`) +
        " The step-by-step trace above shows how far it got." +
        " Editing an existing repository is demanding; small models often read the" +
        " code but fail to produce a valid edit. Try a larger model in Settings."
      : change.fileCount === 0
        ? "The agent reported success but changed no files in the repository."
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

    // Commit the verified change so the branch is a real unit of work.
    // Nothing is pushed - publishing stays the user's decision.
    const commit = await step.run("commit-change", async () => {
      if (isError) return { committed: false, sha: null as string | null };
      const ws = await getWs();
      const title = parseAgentOutput(titleOutput as any);
      const body = (summary || "").replace(/<\/?task_summary>/g, "").trim();
      const res = await commitAll(ws, `${title}

${body}`.trim());
      if (res.committed) {
        await logActivity(projectId, "done", "Committed", `${res.sha} on ${change.branch}`);
      }
      return { committed: res.committed, sha: res.sha };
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

      return prisma.message.create({
        data: {
          projectId,
          content: parseAgentOutput(responseOutput as any),
          role: "ASSISTANT",
          type: "RESULT",
          fragment: {
            create: {
              title: parseAgentOutput(titleOutput as any),
              files: change.files,
              diff: change.diff,
              branch: change.branch,
              commitSha: commit.sha,
              checksPassed: checksPassed ?? null,
              checksOutput: truncate(checksOutput, 20_000),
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
