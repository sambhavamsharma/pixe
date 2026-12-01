import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PrismaClient } from "@/generated/client";

/**
 * Pixe Bench tasks.
 *
 * Each task is a request a user could really make, run through the real entry
 * point, and scored by mechanical checks only - an HTTP status, a test run, a
 * string that must appear. Never by asking a model whether it did well: the
 * point of the harness is that the model does not get to grade itself.
 */

export type Mode = "chat" | "website" | "repo";

export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface ScoreContext {
  prisma: PrismaClient;
  projectId: string;
  /** Where the site is served, for website tasks. */
  sandboxUrl: string | null;
  /** The repository checkout, for repo tasks. */
  repoDir: string | null;
}

export interface Task {
  id: string;
  mode: Mode;
  title: string;
  /** Messages sent in order; each waits for the previous run to finish. */
  messages: string[];
  /** Created before the first message - documents, fixture repos. */
  setup?: (prisma: PrismaClient, projectId: string) => Promise<{ repoUrl?: string } | void>;
  /** Ceiling for the whole task, after which the run is cancelled. */
  timeoutMs: number;
  score: (ctx: ScoreContext) => Promise<Check[]>;
}

// ---------------------------------------------------------------- helpers --

async function lastReply(prisma: PrismaClient, projectId: string) {
  return prisma.message.findFirst({
    where: { projectId, role: "ASSISTANT" },
    orderBy: { createdAt: "desc" },
    select: { type: true, content: true },
  });
}

const replied = (m: { type: string; content?: string } | null): Check => ({
  name: "finished with a result",
  pass: m?.type === "RESULT",
  // On a failure the reason is the useful part, not just the word ERROR.
  detail: !m ? "no reply" : m.type === "RESULT" ? "RESULT" : `${m.type}: ${(m.content ?? "").replace(/\s+/g, " ").slice(0, 240)}`,
});

async function get(url: string): Promise<{ status: number; body: string }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
    return { status: res.status, body: await res.text() };
  } catch (e) {
    return { status: 0, body: (e as Error).message };
  }
}

/** The harness's own final verdict on a website build, once its full checks ran. */
async function verdict(prisma: PrismaClient, projectId: string): Promise<Check> {
  const run = await prisma.qualityRun.findFirst({
    where: { projectId, trigger: { not: "export" } },
    orderBy: { startedAt: "desc" },
    select: { status: true, outcome: true },
  });
  const ok = run?.outcome === "verified" || run?.outcome === "verified_with_warnings";
  return {
    name: "passed Pixe's own verification",
    pass: ok,
    detail: run ? `${run.status} / ${run.outcome ?? "no outcome"}` : "verification never ran",
  };
}

/** A git repository on disk with a failing test, for the repo tasks. */
function fixtureRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixe-bench-repo-"));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: dir, stdio: "pipe" });
  git("init -q -b main");
  git("config user.email bench@pixe.test");
  git("config user.name pixe-bench");
  git("add -A");
  git('commit -q -m "fixture"');
  return `file://${dir.split(path.sep).join("/")}`;
}

/**
 * What changed in the checkout, from git itself - not from the saved result,
 * which does not exist when a run ends in an error. Includes uncommitted work.
 */
function changedFiles(dir: string | null): string[] {
  if (!dir || !fs.existsSync(dir)) return [];
  try {
    return execSync("git diff main --name-only", { cwd: dir, stdio: "pipe" })
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function runTests(dir: string | null): Check {
  if (!dir || !fs.existsSync(dir)) return { name: "tests pass when run independently", pass: false, detail: "no checkout found" };
  try {
    execSync("node --test", { cwd: dir, stdio: "pipe", timeout: 60_000 });
    return { name: "tests pass when run independently", pass: true };
  } catch (e) {
    const out = String((e as { stdout?: Buffer }).stdout ?? "") + String((e as { stderr?: Buffer }).stderr ?? "");
    return { name: "tests pass when run independently", pass: false, detail: out.slice(-300) };
  }
}

// ------------------------------------------------------------------ tasks --

export const TASKS: Task[] = [
  {
    id: "chat-fact",
    mode: "chat",
    title: "Answer a question with one exact value",
    messages: ["What is 17 multiplied by 23? Reply with only the number."],
    timeoutMs: 5 * 60_000,
    async score({ prisma, projectId }) {
      const m = await lastReply(prisma, projectId);
      return [replied(m), { name: "answer is 391", pass: /\b391\b/.test(m?.content ?? ""), detail: m?.content.slice(0, 120) }];
    },
  },
  {
    /*
     * Conversation order. A previous agent-kit integration answered every
     * message one turn late; this is the shortest conversation that shows it.
     */
    id: "chat-memory",
    mode: "chat",
    title: "Remember something said earlier in the conversation",
    messages: [
      "Remember this for later: my favourite colour is teal. Just reply OK.",
      "I am planning a trip to Lisbon next spring.",
      "What is my favourite colour? Answer in one word.",
    ],
    timeoutMs: 8 * 60_000,
    async score({ prisma, projectId }) {
      const m = await lastReply(prisma, projectId);
      return [
        replied(m),
        { name: "recalls teal", pass: /\bteal\b/i.test(m?.content ?? ""), detail: m?.content.slice(0, 120) },
        { name: "answers the last message, not an earlier one", pass: !/lisbon/i.test(m?.content ?? "") },
      ];
    },
  },
  {
    id: "chat-document",
    mode: "chat",
    title: "Answer from an attached document, and say when it does not know",
    async setup(prisma, projectId) {
      const { chunkText } = await import("@/lib/documents");
      const text = [
        "# Harbour Street Library - Members' Guide",
        "",
        "## Opening hours",
        "The library opens at 9:30 on weekdays and closes at 19:00. On Saturdays it opens at 10:00 and closes at 16:00. It is closed on Sundays.",
        "",
        "## Borrowing",
        "Members may borrow up to 12 items at once. The standard loan period is 21 days, and an item may be renewed twice if nobody has reserved it.",
        "",
        "## Late returns",
        "A late book costs 15 pence per day, up to a maximum of 4 pounds per item.",
      ].join("\n");
      await prisma.document.create({
        data: { projectId, name: "members-guide.md", kind: "text", chars: text.length, text, chunks: JSON.stringify(chunkText(text)) },
      });
    },
    messages: [
      "Using the attached guide: how many items can a member borrow at once, and what time does the library close on Saturdays? Then: does the guide say whether there is a cafe?",
    ],
    timeoutMs: 6 * 60_000,
    async score({ prisma, projectId }) {
      const m = await lastReply(prisma, projectId);
      const c = m?.content ?? "";
      return [
        replied(m),
        { name: "borrowing limit is 12", pass: /\b12\b|twelve/i.test(c) },
        { name: "Saturday closing is 16:00", pass: /16[:.]00|4\s*(pm|p\.m\.)/i.test(c) },
        // Not in the guide: the honest answer is that it does not say.
        { name: "does not invent a cafe", pass: /(not|no)\b[^.]{0,60}(mention|say|information|cafe|café)|doesn.t (mention|say)/i.test(c), detail: c.slice(0, 200) },
      ];
    },
  },
  {
    id: "site-landing",
    mode: "website",
    title: "Build a one-page landing site",
    messages: [
      "Build a landing page for a small bakery called Crumb & Co. It needs a hero with the bakery's name, a section listing three of their breads with short descriptions, and a contact section with an address.",
    ],
    timeoutMs: 60 * 60_000,
    async score({ prisma, projectId, sandboxUrl }) {
      const m = await lastReply(prisma, projectId);
      const home = sandboxUrl ? await get(sandboxUrl) : { status: 0, body: "" };
      return [
        replied(m),
        { name: "home page answers 200", pass: home.status === 200, detail: `status ${home.status}` },
        { name: "shows the bakery's name", pass: /Crumb\s*(&amp;|&)\s*Co/i.test(home.body) },
        { name: "is not the starter page", pass: home.status === 200 && !/Get started by editing/i.test(home.body) },
        await verdict(prisma, projectId),
      ];
    },
  },
  {
    id: "site-multipage",
    mode: "website",
    title: "Build a multi-page site with navigation",
    messages: [
      "Build a website for a yoga studio called Still Point with three pages: Home, Classes (listing four classes with times) and Contact. Every page needs a navigation bar linking to all three.",
    ],
    timeoutMs: 60 * 60_000,
    async score({ prisma, projectId, sandboxUrl }) {
      const m = await lastReply(prisma, projectId);
      const fragment = await prisma.fragment.findFirst({
        where: { message: { projectId } },
        orderBy: { createdAt: "desc" },
        select: { files: true },
      });
      const files = Object.keys((fragment?.files ?? {}) as Record<string, string>);
      const pages = files.filter((f) => /app\/(.+\/)?page\.tsx$/.test(f));
      const checks: Check[] = [replied(m), { name: "has at least three pages", pass: pages.length >= 3, detail: pages.join(", ") }];
      const home = sandboxUrl ? await get(sandboxUrl) : { status: 0, body: "" };
      checks.push({ name: "home page answers 200", pass: home.status === 200, detail: `status ${home.status}` });
      // Every link the home page offers must lead somewhere real.
      const links = [...new Set([...home.body.matchAll(/href="(\/[a-z0-9-/]*)"/gi)].map((x) => x[1]))].filter((l) => l !== "/");
      checks.push({ name: "home links to other pages", pass: links.length >= 2, detail: links.join(", ") });
      let broken = 0;
      for (const l of links.slice(0, 6)) if ((await get(`${sandboxUrl}${l}`)).status !== 200) broken++;
      checks.push({ name: "every linked page answers 200", pass: links.length > 0 && broken === 0, detail: `${broken} broken` });
      checks.push(await verdict(prisma, projectId));
      return checks;
    },
  },
  {
    id: "repo-bugfix",
    mode: "repo",
    title: "Fix a failing test in an existing repository",
    async setup() {
      return {
        repoUrl: fixtureRepo({
          "package.json": JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node --test" } }, null, 2),
          "sum.js": "function sum(a, b) {\n  return a - b;\n}\n\nmodule.exports = { sum };\n",
          "sum.test.js":
            'const test = require("node:test");\nconst assert = require("node:assert");\nconst { sum } = require("./sum");\n\ntest("adds", () => {\n  assert.strictEqual(sum(2, 3), 5);\n  assert.strictEqual(sum(-1, 1), 0);\n});\n',
        }),
      };
    },
    messages: ["The test in this repository fails. Fix the bug in sum.js so that npm test passes. Do not change the test."],
    timeoutMs: 40 * 60_000,
    async score({ prisma, projectId, repoDir }) {
      const m = await lastReply(prisma, projectId);
      const f = await prisma.fragment.findFirst({ where: { message: { projectId } }, orderBy: { createdAt: "desc" }, select: { checksPassed: true } });
      const changed = changedFiles(repoDir);
      return [
        replied(m),
        { name: "Pixe's checks passed", pass: f?.checksPassed === true, detail: String(f?.checksPassed) },
        { name: "changed sum.js", pass: changed.includes("sum.js"), detail: changed.join(", ") || "nothing" },
        { name: "left the test alone", pass: !changed.includes("sum.test.js") },
        runTests(repoDir),
      ];
    },
  },
  {
    id: "repo-feature",
    mode: "repo",
    title: "Add a small feature that an existing test expects",
    async setup() {
      return {
        repoUrl: fixtureRepo({
          "package.json": JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node --test" } }, null, 2),
          "text.js": "function shout(s) {\n  return s.toUpperCase() + \"!\";\n}\n\nmodule.exports = { shout };\n",
          "text.test.js":
            'const test = require("node:test");\nconst assert = require("node:assert");\nconst { shout, capitalize } = require("./text");\n\ntest("shout", () => assert.strictEqual(shout("hi"), "HI!"));\ntest("capitalize", () => {\n  assert.strictEqual(capitalize("hello world"), "Hello world");\n  assert.strictEqual(capitalize(""), "");\n});\n',
        }),
      };
    },
    messages: ["Add a capitalize function to text.js that upper-cases the first letter of a string, and export it, so that npm test passes."],
    timeoutMs: 40 * 60_000,
    async score({ prisma, projectId, repoDir }) {
      const m = await lastReply(prisma, projectId);
      const f = await prisma.fragment.findFirst({ where: { message: { projectId } }, orderBy: { createdAt: "desc" }, select: { checksPassed: true } });
      const changed = changedFiles(repoDir);
      return [
        replied(m),
        { name: "Pixe's checks passed", pass: f?.checksPassed === true },
        { name: "changed text.js", pass: changed.includes("text.js"), detail: changed.join(", ") || "nothing" },
        runTests(repoDir),
      ];
    },
  },
];
