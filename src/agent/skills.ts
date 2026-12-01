import fs from "node:fs";
import path from "node:path";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { noteActivity } from "@/lib/run-context";
import { toolParams } from "@/lib/tool-schema";

import { canonicalArgs, type AfterToolHook } from "./tool-pipeline";

/**
 * Skills: instructions an agent gets only when they apply.
 *
 * The build prompt is resent on every turn, and much of it is rules for
 * situations most builds never meet - which packages work on React 19, how
 * not to guess a shadcn variant. Agent Skills (the SKILL.md format Strands,
 * Claude Code and others load) keep that text out until it is needed: the
 * prompt carries one line per skill, and the body arrives on demand.
 *
 * Two ways in, because small models rarely ask for help on their own:
 *   - loadSkill({ name }) - the model asks;
 *   - triggers - when a tool call shows the skill applies (an `npm install`,
 *     a verifyApp report naming components/ui), the pipeline appends the skill
 *     to that call's result. Once per skill per run.
 *
 * Skills ship with Pixe (src/skills/<name>/SKILL.md, PIXE_SKILLS_DIR to
 * override). A repository's own skills are NOT loaded: repository content is
 * untrusted, and a skill is instructions.
 */

export interface SkillTrigger {
  tool: string;
  /** Matched against the call's canonical JSON arguments. */
  args?: RegExp;
  /** Matched against the call's result. */
  result?: RegExp;
}

export interface Skill {
  name: string;
  description: string;
  /** Agents that may use it; "*" for all. */
  agents: string[];
  triggers: SkillTrigger[];
  body: string;
}

export const skillsRoot = (): string => path.resolve(process.env.PIXE_SKILLS_DIR ?? path.join(process.cwd(), "src", "skills"));

/**
 * The frontmatter, for the one shape skills use here: `key: value` lines and a
 * `triggers:` list of `- tool: x` items with indented `args:`/`result:`. Not a
 * YAML parser, and it says so rather than half-reading a file it does not
 * understand.
 */
export function parseSkill(text: string, fallbackName: string): Skill {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${fallbackName}: SKILL.md has no frontmatter`);
  const [, head, body] = m;
  const fields: Record<string, string> = {};
  const triggers: SkillTrigger[] = [];
  let inTriggers = false;
  for (const raw of head.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const top = /^([a-z]+):\s*(.*)$/.exec(raw);
    if (top) {
      inTriggers = top[1] === "triggers";
      if (!inTriggers) fields[top[1]] = top[2].trim();
      continue;
    }
    const item = /^\s*-\s*tool:\s*(\S+)\s*$/.exec(raw);
    if (inTriggers && item) {
      triggers.push({ tool: item[1] });
      continue;
    }
    const sub = /^\s+(args|result):\s*(.+)$/.exec(raw);
    if (inTriggers && sub && triggers.length) {
      triggers[triggers.length - 1][sub[1] as "args" | "result"] = new RegExp(sub[2].trim(), "i");
      continue;
    }
    throw new Error(`${fallbackName}: cannot read frontmatter line "${raw.trim()}"`);
  }
  const name = fields.name || fallbackName;
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`${fallbackName}: skill name "${name}" must be lowercase words joined by hyphens`);
  if (!fields.description) throw new Error(`${name}: a skill needs a description`);
  return {
    name,
    description: fields.description,
    agents: (fields.agents || "*").split(",").map((a) => a.trim()).filter(Boolean),
    triggers,
    body: body.trim(),
  };
}

let cache: { dir: string; at: number; skills: Skill[] } | null = null;

/** Every skill in the skills folder. A malformed one is skipped with a warning, never half-loaded. */
export function loadSkills(dir = skillsRoot()): Skill[] {
  if (cache && cache.dir === dir && Date.now() - cache.at < 30_000) return cache.skills;
  const skills: Skill[] = [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    entries = [];
  }
  for (const entry of entries.sort()) {
    const file = path.join(dir, entry, "SKILL.md");
    try {
      skills.push(parseSkill(fs.readFileSync(file, "utf8"), entry));
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") console.warn("[skills] skipped:", (e as Error)?.message);
    }
  }
  cache = { dir, at: Date.now(), skills };
  return skills;
}

const forAgent = (skills: readonly Skill[], agent: string) => skills.filter((s) => s.agents.includes("*") || s.agents.includes(agent));

/** One line per skill, for the system prompt; "" when the agent has none. */
export function skillsPrompt(skills: readonly Skill[], agent: string): string {
  const mine = forAgent(skills, agent);
  if (!mine.length) return "";
  return (
    "Skills - extra instructions for particular situations. Load one with loadSkill when it applies:\n" +
    mine.map((s) => `- ${s.name}: ${s.description}`).join("\n")
  );
}

const render = (s: Skill) => `[Pixe skill: ${s.name}]\n${s.body}`;

/** Skills a run has already shown each agent (agents see only their own history), so neither the tool nor a trigger repeats one. */
export class SkillSession {
  readonly shown = new Set<string>();
  constructor(readonly skills: readonly Skill[]) {}

  hasSkillsFor(agent: string): boolean {
    return forAgent(this.skills, agent).length > 0;
  }

  /** The after-tool hook that attaches a skill when a call shows it applies. */
  triggerHook(): AfterToolHook {
    return ({ agent, tool, args, result }) => {
      const argText = canonicalArgs(args);
      for (const s of forAgent(this.skills, agent)) {
        if (this.shown.has(`${agent}:${s.name}`)) continue;
        const hit = s.triggers.some(
          (t) => t.tool === tool && (!t.args || t.args.test(argText)) && (!t.result || t.result.test(result)) && (t.args || t.result),
        );
        if (hit) {
          this.shown.add(`${agent}:${s.name}`);
          void noteActivity("plan", `Gave the agent the ${s.name} skill`, `after a ${tool} call`);
          return render(s);
        }
      }
      return null;
    };
  }

  loadSkillTool() {
    return createTool({
      name: "loadSkill",
      description: "Load one of the skills listed in your instructions: extra rules for a particular situation.",
      parameters: toolParams({ name: z.string() }),
      handler: async ({ name }, { agent }) => {
        const mine = forAgent(this.skills, agent?.name ?? "*");
        const skill = mine.find((s) => s.name === name.trim());
        if (!skill) return `No skill "${name}". Available: ${mine.map((s) => s.name).join(", ") || "none"}.`;
        const key = `${agent?.name ?? "*"}:${skill.name}`;
        if (this.shown.has(key)) return `${skill.name} is already loaded earlier in this run - see above.`;
        this.shown.add(key);
        return render(skill);
      },
    });
  }
}
