/**
 * Prompt sections that can be switched off one at a time, to find out which
 * ones earn their place.
 *
 * The build prompts run to thousands of tokens and none of it has ever been
 * tested line by line. Anthropic removed most of Claude Code's system prompt
 * for Opus 5 with no regression in its evals, because the lines encoded
 * corrections for behaviour the model no longer had. The method is ablation:
 * remove one section, run the eval set (src/evals), keep the removal if
 * nothing got worse.
 *
 * A section is a line of its own that reads like a heading - "Runtime
 * Execution (Strict Rules):", "Imports must resolve (CRITICAL):" - and runs to
 * the next one. Its id is the heading as a slug ("runtime-execution-strict-rules").
 * `PIXE_PROMPT_ABLATE=id,id` removes those sections from every agent prompt
 * that has them (applied in src/agent/harness.ts); unknown ids are reported,
 * never silently ignored.
 */

export interface PromptSection {
  id: string;
  heading: string;
  start: number;
  end: number;
  chars: number;
}

const HEADING = /^[A-Z][A-Za-z0-9 ,/&()'"-]{2,70}:\s*$/;

export const slug = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function promptSections(prompt: string): PromptSection[] {
  const lines = prompt.split("\n");
  const sections: PromptSection[] = [];
  let offset = 0;
  const starts: { heading: string; start: number }[] = [];
  for (const line of lines) {
    if (HEADING.test(line.trim()) && line === line.trimStart()) starts.push({ heading: line.trim().replace(/:\s*$/, ""), start: offset });
    offset += line.length + 1;
  }
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1].start : prompt.length;
    sections.push({ id: slug(starts[i].heading), heading: starts[i].heading, start: starts[i].start, end, chars: end - starts[i].start });
  }
  return sections;
}

export function ablatePrompt(prompt: string, ids: readonly string[]): { prompt: string; removed: string[] } {
  if (!ids.length) return { prompt, removed: [] };
  const wanted = new Set(ids);
  const hits = promptSections(prompt).filter((s) => wanted.has(s.id));
  let out = prompt;
  for (const s of [...hits].sort((a, b) => b.start - a.start)) out = out.slice(0, s.start) + out.slice(s.end);
  return { prompt: out, removed: hits.map((s) => s.id) };
}

/** The sections to remove for this process, from PIXE_PROMPT_ABLATE. */
export const ablationFromEnv = (): string[] =>
  (process.env.PIXE_PROMPT_ABLATE ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
