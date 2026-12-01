import { createTool, type Tool } from "@inngest/agent-kit";
import { z } from "zod";

import { whenServerReady } from "@/inngest/sandbox";
import { getSandbox } from "@/inngest/utils";
import {
  checkFileContent,
  ensureLayoutStyles,
  localImportSpecifiers,
} from "@/lib/file-content";
import { recordLiveFile } from "@/lib/run-context";
import { syntaxErrors } from "@/lib/syntax-check";
import { toolParams } from "@/lib/tool-schema";

/**
 * The website agents' tools, shared by everything that edits a generated site:
 * the build network, the visual refinement step and the repair agent.
 *
 * They used to be closures inside runWebsiteTask, which meant a repair started
 * from the project page - outside any build - had no way to write a file the
 * way a build does: through the same content guards, the same stylesheet
 * repair, the same live-file record and the same missing-import warning.
 */

export interface WebsiteToolState {
  files: { [path: string]: string };
  buildPassed?: boolean;
}

export interface WebsiteToolDeps {
  projectId: string;
  sandboxId: string;
  logActivity: (phase: string, label: string, detail?: string) => Promise<void>;
  /** Verification as the agent sees it: a gate and a report to read. */
  verify: () => Promise<{ passed: boolean; report: string }>;
  /** Told about every file a tool writes, for callers that track what changed. */
  onWrite?: (path: string, content: string) => void;
}

/**
 * Run tool work, using an Inngest step when one exists.
 *
 * This pipeline runs outside Inngest, so agent-kit passes no `step`. The old
 * `step?.run(...)` form then short-circuits to undefined and the work never
 * happens - the tool looks like it was called but nothing is written.
 */
export const withStep = async <T>(
  step: { run: (id: string, fn: () => Promise<T>) => Promise<T> } | undefined,
  id: string,
  fn: () => Promise<T>,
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
export const missingLocalImports = async (
  sandbox: { files: { read(p: string): Promise<string> } },
  filePath: string,
  content: string,
): Promise<{ specifier: string; suggestedPath: string }[]> => {
  const missing: { specifier: string; suggestedPath: string }[] = [];

  for (const { specifier, candidates } of localImportSpecifiers(filePath, content)) {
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
    if (!found) {
      // candidates[0] is the ".ts" variant of the resolved base path;
      // candidates[1] (when present - a literal extension like ".css"
      // collapses this to a single-entry list) is the same base as ".tsx",
      // the extension every component/page in this pipeline actually uses.
      // Handing back a concrete path - not just the import specifier - stops
      // a model from resolving "@/components/about" (workspace root, per
      // tsconfig's "@/*": ["./*"]) onto the wrong directory, as one already
      // did by creating it under app/components/ instead.
      const suggestedPath = candidates.length > 1 ? candidates[1] : candidates[0];
      missing.push({ specifier, suggestedPath });
    }
  }

  return missing;
};

export function createWebsiteTools<S extends WebsiteToolState>(deps: WebsiteToolDeps) {
  const { projectId, sandboxId, logActivity } = deps;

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
          // An agent's curl against a server still compiling its first page
          // would read as the site being down.
          await whenServerReady(projectId);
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
          console.error(`Command failed: ${e} \nstdout: ${buffers.stdout}\nstderr: ${buffers.stderr}`);
          return `Command failed: ${e} \nstdout: ${buffers.stdout}\nstderr: ${buffers.stderr}`;
        }
      });
    },
  });

  /*
   * Several files per call, with a check on each as it is written.
   *
   * This took one file per call for a long time: models batched a whole app
   * into a single argument, and several pages of JSX in one JSON string came
   * back malformed often enough to kill the run ("Failed to parse JSON with
   * backticks"). Two things have changed since. The throttle now repairs
   * malformed arguments, and a call cut off mid-way is dropped with a note
   * asking for smaller pieces instead of ending the run (src/lib/tool-json.ts).
   * And the free tier allows 50 requests a day: a ten-page site written one
   * file per request spent ten or more of them on writing alone.
   *
   * So a call takes a few files - a page and the components it imports go
   * together, which also means the missing-import check below sees them all
   * at once instead of warning about a sibling the next call was about to
   * write. Each file is syntax-checked as it is written (src/lib/syntax-check.ts),
   * so a stray brace is reported with its line now rather than by verifyApp
   * minutes later. A file that fails a check is not written; the others are.
   */
  const MAX_FILES_PER_CALL = 6;
  type Written = { path: string; content: string; repairedStyles: boolean };

  const createOrUpdateFilesTool = createTool({
    name: "createOrUpdateFiles",
    description:
      `Create or update files in the sandbox: { "files": [{ "path": "app/page.tsx", "content": "..." }] }. ` +
      `Send up to ${MAX_FILES_PER_CALL} files per call - a page together with the components it imports. ` +
      "Keep one call under about 600 lines in total; a long file goes in a call of its own.",
    parameters: toolParams({
      files: z
        .array(
          z.object({
            path: z.string().describe('Relative path, e.g. "app/page.tsx"'),
            content: z.string().describe("The complete contents of the file"),
          }),
        )
        .describe(`1 to ${MAX_FILES_PER_CALL} files`),
    }),
    handler: async (args, { step, network }: Tool.Options<S>) => {
      // The old single-file shape still arrives from conversations that began
      // before this changed; accept it rather than fail the call.
      const legacy = args as unknown as { path?: string; content?: string };
      const files: { path: string; content: string }[] = Array.isArray(args.files)
        ? args.files
        : legacy.path && typeof legacy.content === "string"
          ? [{ path: legacy.path, content: legacy.content }]
          : [];
      if (!files.length) {
        return 'Error: no files given. Call createOrUpdateFiles({ "files": [{ "path": "app/page.tsx", "content": "..." }] }).';
      }

      const lines: string[] = [];
      const accepted: { path: string; content: string; repaired: boolean }[] = [];
      for (const f of files.slice(0, MAX_FILES_PER_CALL)) {
        // Reject content that cannot compile before it reaches disk, and hand
        // the model a corrective message instead of a broken file.
        const checked = checkFileContent(f.path, f.content);
        if (checked.error) {
          lines.push(`NOT WRITTEN ${f.path}: ${checked.error.replace(/^ERROR:\s*/, "")}`);
          continue;
        }
        const syntax = syntaxErrors(f.path, checked.content);
        if (syntax.length) {
          lines.push(`NOT WRITTEN ${f.path}: it does not parse - ${syntax.join("; ")}. Fix those lines and send the whole file again.`);
          continue;
        }
        // Restores the stylesheet import if the root layout lost it. Without
        // it every Tailwind class is inert and the site renders as raw HTML,
        // while still compiling and returning 200.
        const styled = ensureLayoutStyles(f.path, checked.content);
        accepted.push({ path: f.path, content: styled.content, repaired: styled.repaired });
      }
      if (files.length > MAX_FILES_PER_CALL) {
        lines.push(
          `NOT WRITTEN: ${files.slice(MAX_FILES_PER_CALL).map((f) => f.path).join(", ")} - at most ${MAX_FILES_PER_CALL} files per call. Send them in the next call.`,
        );
      }

      const result = await withStep<{ written: Written[]; missing: { file: string; specifier: string; suggestedPath: string }[] } | string>(
        step,
        "createOrUpdateFiles",
        async () => {
          try {
            const sandbox = await getSandbox(sandboxId);
            const written: Written[] = [];
            for (const f of accepted) {
              await sandbox.files.write(f.path, f.content);
              deps.onWrite?.(f.path, f.content);
              await logActivity("code", "Wrote file", f.path);
              // Surfaces it in the Files tab straight away, rather than at the
              // end of the run when the fragment is finally created.
              await recordLiveFile(projectId, f.path, f.content);
              written.push({ path: f.path, content: f.content, repairedStyles: f.repaired });
            }
            // After every file is on disk, so siblings in this call resolve.
            const missing: { file: string; specifier: string; suggestedPath: string }[] = [];
            for (const w of written) {
              for (const m of await missingLocalImports(sandbox, w.path, w.content)) missing.push({ file: w.path, ...m });
            }
            return { written, missing };
          } catch (e) {
            return "Error: " + e;
          }
        },
      );

      if (typeof result === "string") return [result, ...lines].join("\n");

      if (network && result.written.length) {
        network.state.data.files = {
          ...(network.state.data.files || {}),
          ...Object.fromEntries(result.written.map((w) => [w.path, w.content])),
        };
      }
      lines.unshift(...result.written.map((w) => `OK: wrote ${w.path}`));
      for (const w of result.written) {
        if (w.repairedStyles) {
          await logActivity("code", "Restored the stylesheet import", w.path);
          lines.push(
            `Note: ${w.path} was missing \`import "./globals.css"\`, which has been added - without it no Tailwind class does anything. Keep that import in every version of this file.`,
          );
        }
      }
      if (result.missing.length) {
        await logActivity(
          "code",
          "Missing imports",
          result.missing.map((m) => `${m.file} needs ${m.specifier}`).join("; "),
        );
        lines.push(
          "These imports point at files that do not exist: " +
            result.missing.map((m) => `"${m.specifier}" in ${m.file} (create it at "${m.suggestedPath}", not somewhere else)`).join(", ") +
            ". Create them now with createOrUpdateFiles at the exact paths given, or put the markup inline. " +
            "The page cannot render until then, so do this before calling verifyApp.",
        );
      }
      return lines.join("\n");
    },
  });

  const readFileTool = createTool({
    name: "readFile",
    description: 'Read one or more files from the sandbox, e.g. { "files": ["app/page.tsx"] }',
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

  const verifyAppTool = createTool({
    name: "verifyApp",
    description:
      "Type-check the project and confirm the running dev server renders every page and that they run in a browser without errors. Returns 'OK' or the errors to fix. Does NOT build/start the app, so it is always safe to call. You MUST call this before finishing.",
    parameters: toolParams({}),
    handler: async (_args, { step, network }: Tool.Options<S>) => {
      return await withStep(step, "verifyApp", async () => {
        // Announced before it runs, not after. A type-check plus a render
        // check takes a couple of minutes, and logging only the result left
        // the feed silent throughout - which reads as the run having died.
        await logActivity("verify", "Running checks");
        const { passed, report } = await deps.verify();
        if (network) network.state.data.buildPassed = passed;
        await logActivity("verify", passed ? "Checks passed" : "Checks failed");

        // Report how much the agent has actually built. Cheap models tend to
        // dump everything into page.tsx; surfacing the count nudges them to
        // split the UI into components before finishing.
        const written = Object.keys(network?.state.data.files || {});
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

  return { terminalTool, createOrUpdateFilesTool, readFileTool, verifyAppTool };
}
