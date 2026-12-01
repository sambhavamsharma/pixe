import fs from "node:fs";
import path from "node:path";

import { createAgent, type Message } from "@inngest/agent-kit";
import { describe, expect, it } from "vitest";

import { WEBSITE_BUILD_PROMPT } from "@/prompt-website";
import { tempDir } from "@/test/helpers";

/*
 * The four harness features borrowed from Strands: phase-scoped history,
 * outputs kept on disk, the checklist, and skills on demand.
 *
 * Trace and spill files go to a temp folder; set before anything reads it.
 */
process.env.PIXE_TRACE_DIR = tempDir("harness-features");

const { scopeHistory } = await import("./phase-history");
const { ToolPipeline, DEFAULT_PIPELINE, spillDir } = await import("./tool-pipeline");
const { budgetHistory } = await import("./history-budget");
const checklist = await import("./checklist");
const skills = await import("./skills");
const { createRunHarness } = await import("./harness");

const user = (content: string): Message => ({ type: "text", role: "user", content });
const said = (content: string): Message => ({ type: "text", role: "assistant", content });
const call = (id: string, name: string): Message => ({ type: "tool_call", role: "assistant", stop_reason: "tool", tools: [{ type: "tool", id, name, input: {} }] });
const result = (id: string, name: string, content: string): Message => ({ type: "tool_result", role: "tool_result", stop_reason: "tool", tool: { type: "tool", id, name, input: {} }, content: { data: content } });

/** A repo run so far: the explorer read a big file, the planner planned. */
const RESULTS = [
  { agentName: "explore-agent", output: [call("c1", "readFiles")], toolCalls: [result("c1", "readFiles", "x".repeat(20_000))] },
  { agentName: "explore-agent", output: [said("<findings>math.js exports add</findings>")], toolCalls: [] },
  { agentName: "plan-agent", output: [said("<plan>add multiply</plan>")], toolCalls: [] },
  { agentName: "edit-agent", output: [call("c2", "writeFile")], toolCalls: [result("c2", "writeFile", "OK: wrote math.js")] },
];

describe("phase-scoped history", () => {
  it("gives an agent its own turns in full and only the others' reports", () => {
    const { history, hidden } = scopeHistory([user("Add multiply.")], RESULTS, "edit-agent");
    expect(history).toEqual([
      user("Add multiply."),
      said("<findings>math.js exports add</findings>"),
      said("<plan>add multiply</plan>"),
      call("c2", "writeFile"),
      result("c2", "writeFile", "OK: wrote math.js"),
    ]);
    // The explorer's 20,000-character read is not resent to the editor.
    expect(JSON.stringify(history)).not.toContain("xxxxxxxxxx");
    expect(hidden).toBe(2);
  });

  it("lets agents in one group share everything", () => {
    const { history } = scopeHistory([], RESULTS, "edit-agent", [["explore-agent", "edit-agent"]]);
    expect(history.filter((m) => m.type === "tool_result")).toHaveLength(2);
  });

  it("is what the harness hands an agent at the start of its turn", async () => {
    const harness = createRunHarness({ projectId: "", contextWindow: 200_000, skills: false });
    const agent = harness.harnessAgent(createAgent({ name: "edit-agent", system: "You edit.", tools: [] }));
    const network = { state: { messages: [user("Add multiply.")], results: RESULTS, data: {} } };
    const out = await agent.lifecycles!.onStart!({ agent, network, input: "", prompt: [{ type: "text", role: "system", content: "You edit." }], history: [] } as never);
    expect(out.history).toHaveLength(5);
    expect(out.history.some((m) => m.type === "tool_result" && m.tool.name === "readFiles")).toBe(false);
  });
});

describe("outputs kept on disk", () => {
  it("survives the pipeline that cut it - a resumed run reads it back", () => {
    const text = "a".repeat(30_000) + "THE END";
    const first = new ToolPipeline({ ...DEFAULT_PIPELINE, projectId: "proj-1", runId: "run-1" });
    const id = first.spill(text);
    expect(fs.readFileSync(path.join(spillDir("proj-1", "run-1"), `${id}.txt`), "utf8")).toBe(text);
    // Same text, same id: kept once.
    expect(first.spill(text)).toBe(id);

    // A later run of the same project, after a restart: nothing in memory.
    const resumed = new ToolPipeline({ ...DEFAULT_PIPELINE, projectId: "proj-1", runId: "run-2" });
    expect(resumed.readSpill(id, 30_000, 100)).toContain("THE END");
    // Only well-formed ids reach the disk.
    expect(resumed.readSpill("../../etc/passwd", 0, 10)).toMatch(/^No saved output/);
  });

  it("archives what the history budget cuts and drops, and says how to read it", () => {
    const kept: string[] = [];
    const archive = (t: string) => {
      kept.push(t);
      return `out-${String(kept.length).padStart(12, "0")}`;
    };
    const h: Message[] = [user("Build it.")];
    for (let i = 0; i < 12; i++) h.push(said(`turn ${i}`), call(`c${i}`, "readFile"), result(`c${i}`, "readFile", `${i}`.repeat(8_000)));
    const out = budgetHistory(h, { budgetTokens: 6_000, keepRecent: 6, archive });

    const note = out.history.find((m) => m.type === "text" && m.role === "user" && String(m.content).includes("left out to fit"));
    expect(String((note as { content: string }).content)).toMatch(/readToolOutput\(\{ "id": "out-\d{12}"/);
    // The dropped turns are in the archive, readable as text.
    expect(kept.some((t) => t.includes("[result of readFile]") && t.includes("0".repeat(100)))).toBe(true);
    // A cut result names where its full text went.
    expect(JSON.stringify(out.history)).toMatch(/the full text is kept: readToolOutput/);
  });
});

describe("checklist", () => {
  it("is written whole by the tool, shown to the agent, and sends an unfinished build back at most twice", async () => {
    const data: import("./checklist").ChecklistState = {};
    const tool = checklist.createChecklistTool();
    const reply = await tool.handler(
      { items: [{ task: "Home page", status: "done" }, { task: "Menu page", status: "in_progress" }, { task: "Blog", status: "skipped" }] },
      { network: { state: { data } } } as never,
    );
    expect(reply).toBe("Checklist saved (1 of 2 done). Next: Menu page.");
    expect(checklist.checklistPrompt(data, { planner: false })).toBe(
      "Checklist (keep it current with updateChecklist as you finish items):\n[done] Home page\n[in progress] Menu page\n[skipped] Blog",
    );

    expect(checklist.shouldSendBack(data)).toBe(true);
    expect(checklist.checklistPrompt(data, { planner: false })).toMatch(/^You said you were finished, but these checklist items are still open/);
    expect(checklist.shouldSendBack(data)).toBe(true);
    // Bounded: a model that will not finish does not hold the run.
    expect(checklist.shouldSendBack(data)).toBe(false);

    // Nothing open, nothing to send back.
    expect(checklist.shouldSendBack({ checklist: [{ task: "x", status: "done" }] })).toBe(false);
  });

  it("asks the planner for one, and says nothing to anyone else until one exists", () => {
    expect(checklist.checklistPrompt({}, { planner: true })).toMatch(/write your plan as a checklist/);
    expect(checklist.checklistPrompt({}, { planner: false })).toBe("");
  });
});

describe("skills", () => {
  const shipped = skills.loadSkills();

  it("ships the two skills, each readable, for the website agents only", () => {
    expect(shipped.map((s) => s.name)).toEqual(["react19-packages", "shadcn-components"]);
    expect(skills.skillsPrompt(shipped, "code-agent")).toContain("- react19-packages: ");
    expect(skills.skillsPrompt(shipped, "edit-agent")).toBe("");
  });

  it("took the rules out of the build prompt and into the skills", () => {
    expect(WEBSITE_BUILD_PROMPT).not.toContain("react-beautiful-dnd");
    expect(WEBSITE_BUILD_PROMPT).toContain("react19-packages skill");
    expect(shipped.find((s) => s.name === "react19-packages")!.body).toContain("react-beautiful-dnd");
    expect(WEBSITE_BUILD_PROMPT).not.toContain('variant="primary"');
    expect(shipped.find((s) => s.name === "shadcn-components")!.body).toContain('there is no "primary"');
  });

  it("attaches a skill when a call shows it applies - once per agent", () => {
    const session = new skills.SkillSession(shipped);
    const hook = session.triggerHook();
    const install = { agent: "code-agent", tool: "terminal", args: { command: "npm install react-beautiful-dnd --yes" }, result: "added 3 packages" };
    expect(hook(install)).toMatch(/^\[Pixe skill: react19-packages\]/);
    expect(hook(install)).toBeNull();
    // Another agent has not seen it.
    expect(hook({ ...install, agent: "qa-agent" })).toMatch(/react19-packages/);
    // Unrelated calls attach nothing.
    expect(hook({ agent: "code-agent", tool: "terminal", args: { command: "ls" }, result: "" })).toBeNull();
    expect(hook({ agent: "code-agent", tool: "verifyApp", args: {}, result: "app/page.tsx: Property 'variant' does not exist on type" })).toMatch(/shadcn-components/);
  });

  it("loads a skill on request, and refuses names it does not have", async () => {
    const session = new skills.SkillSession(shipped);
    const tool = session.loadSkillTool();
    const ctx = { agent: { name: "code-agent" } } as never;
    expect(await tool.handler({ name: "shadcn-components" }, ctx)).toMatch(/^\[Pixe skill: shadcn-components\]/);
    expect(await tool.handler({ name: "shadcn-components" }, ctx)).toMatch(/already loaded/);
    expect(await tool.handler({ name: "nope" }, ctx)).toBe('No skill "nope". Available: react19-packages, shadcn-components.');
  });

  it("refuses a malformed skill rather than half-reading it", () => {
    expect(() => skills.parseSkill("no frontmatter", "x")).toThrow(/no frontmatter/);
    expect(() => skills.parseSkill("---\nname: Bad Name\ndescription: d\n---\nbody", "x")).toThrow(/lowercase/);
    expect(() => skills.parseSkill("---\nname: ok\ndescription: d\nweird line\n---\nbody", "x")).toThrow(/cannot read/);
  });
});
