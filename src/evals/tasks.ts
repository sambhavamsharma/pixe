/**
 * The eval set: a fixed list of requests, each with checks that decide whether
 * the result is right, run by src/evals/runner.ts.
 *
 * Without one, no harness change could be shown to help: "it seemed better"
 * on one build. A third of published agent harnesses ship with no eval at all,
 * and the same model scored 68% in one harness and 88% in another - the
 * harness is what is being measured here, with the model held fixed.
 *
 * Checks look at the world, not at what the agent says it did (DeepSeek
 * Harness's rule): files on disk, commands run in the workspace, the
 * verification Pixe ran itself. Repo tasks bring their own small repository,
 * so they need no network and no GitHub.
 */

export type Assertion =
  /** A page exists for this route (app/<route>/page.tsx, route groups allowed). */
  | { kind: "route"; path: string }
  /** Some written file matches. */
  | { kind: "text"; pattern: string; flags?: string }
  | { kind: "minFiles"; count: number }
  /** The latest verification reached at least this outcome. */
  | { kind: "verification"; atLeast: "verified" | "verified_with_warnings" }
  /** A command run in the repo workspace exits 0. */
  | { kind: "command"; run: string }
  | { kind: "fileContains"; file: string; pattern: string; flags?: string }
  | { kind: "fileLacks"; file: string; pattern: string; flags?: string }
  /** The file is byte-identical to the fixture. */
  | { kind: "fileUnchanged"; file: string };

export interface EvalTask {
  id: string;
  mode: "website" | "repo";
  prompt: string;
  /** Repo tasks: the repository's files, committed on main. */
  fixture?: Record<string, string>;
  assertions: Assertion[];
}

const NODE_TEST = { "package.json": JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node test.js" } }, null, 2) + "\n" };

export const EVAL_TASKS: EvalTask[] = [
  /* ------------------------------------------------------------ websites */
  {
    id: "web-bakery",
    mode: "website",
    prompt:
      "A landing page for Ember & Oak, a wood-fired bakery in Lisbon: a hero, three menu highlights with prices, opening hours and the address.",
    assertions: [
      { kind: "route", path: "/" },
      { kind: "text", pattern: "Ember\\s*(&|&amp;|and)\\s*Oak" },
      { kind: "text", pattern: "Lisbon" },
      { kind: "minFiles", count: 3 },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-portfolio",
    mode: "website",
    prompt: "A portfolio site for a product designer called Ines Duarte, with Work, About and Contact pages.",
    assertions: [
      { kind: "route", path: "/" },
      { kind: "route", path: "/work" },
      { kind: "route", path: "/about" },
      { kind: "route", path: "/contact" },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-saas-pricing",
    mode: "website",
    prompt: "A marketing site for Tallyhook, a webhook debugging tool, with a pricing page of three plans and a FAQ.",
    assertions: [
      { kind: "route", path: "/" },
      { kind: "route", path: "/pricing" },
      { kind: "text", pattern: "FAQ|Frequently asked", flags: "i" },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-ramen-menu",
    mode: "website",
    prompt: "A site for Kumo, a ramen restaurant, with a menu page listing at least eight dishes with prices.",
    assertions: [
      { kind: "route", path: "/" },
      { kind: "route", path: "/menu" },
      { kind: "text", pattern: "(\\$|€|£|¥)\\s?\\d" },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-customers-app",
    mode: "website",
    prompt: "An app to manage my customers: name, email, company and notes. I need to list, add, edit and delete them.",
    assertions: [
      { kind: "route", path: "/customers" },
      { kind: "text", pattern: "model\\s+Customer" },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-task-tracker",
    mode: "website",
    prompt: "A simple task tracker where I can add tasks with a due date and mark them done.",
    assertions: [
      { kind: "text", pattern: "due", flags: "i" },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-meetup-rsvp",
    mode: "website",
    prompt: "A page for a community meetup on 12 March with an RSVP form (name, email, number of guests) that validates what is entered.",
    assertions: [
      { kind: "text", pattern: "RSVP", flags: "i" },
      { kind: "text", pattern: "type=[\"']email[\"']|z\\.string\\(\\)\\.email|@", flags: "i" },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },
  {
    id: "web-cli-docs",
    mode: "website",
    prompt: "A documentation site for an open-source CLI called gitwhy, with Getting started, Commands and FAQ pages.",
    assertions: [
      { kind: "route", path: "/" },
      { kind: "text", pattern: "gitwhy" },
      { kind: "minFiles", count: 4 },
      { kind: "verification", atLeast: "verified_with_warnings" },
    ],
  },

  /* ---------------------------------------------------------------- repos */
  {
    id: "repo-add-function",
    mode: "repo",
    prompt: "Add a multiply(a, b) function to math.js, export it, and add a test for it in test.js.",
    fixture: {
      ...NODE_TEST,
      "math.js": "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n",
      "test.js": 'const assert = require("node:assert");\nconst { add } = require("./math.js");\n\nassert.strictEqual(add(2, 3), 5);\nconsole.log("ok");\n',
    },
    assertions: [
      { kind: "command", run: "node -e \"process.exit(require('./math.js').multiply(3, 4) === 12 ? 0 : 1)\"" },
      { kind: "command", run: "node test.js" },
      { kind: "fileContains", file: "test.js", pattern: "multiply" },
    ],
  },
  {
    id: "repo-fix-bug",
    mode: "repo",
    prompt: "The slugify test fails. Fix slugify so the test passes, without changing the test.",
    fixture: {
      ...NODE_TEST,
      "slugify.js": 'function slugify(s) {\n  return s.trim().replace(/\\s+/g, "-");\n}\n\nmodule.exports = { slugify };\n',
      "test.js":
        'const assert = require("node:assert");\nconst { slugify } = require("./slugify.js");\n\nassert.strictEqual(slugify("  Hello World "), "hello-world");\nconsole.log("ok");\n',
    },
    assertions: [
      { kind: "command", run: "node test.js" },
      { kind: "fileUnchanged", file: "test.js" },
    ],
  },
  {
    id: "repo-rename",
    mode: "repo",
    prompt: "Rename the function getUser to fetchUser everywhere in the repository.",
    fixture: {
      ...NODE_TEST,
      "users.js": 'function getUser(id) {\n  return { id, name: "user" + id };\n}\n\nmodule.exports = { getUser };\n',
      "profile.js": 'const { getUser } = require("./users.js");\n\nfunction profile(id) {\n  return getUser(id).name;\n}\n\nmodule.exports = { profile };\n',
      "test.js":
        'const assert = require("node:assert");\nconst { getUser } = require("./users.js");\nconst { profile } = require("./profile.js");\n\nassert.strictEqual(getUser(1).id, 1);\nassert.strictEqual(profile(2), "user2");\nconsole.log("ok");\n',
    },
    assertions: [
      { kind: "command", run: "node test.js" },
      { kind: "fileLacks", file: "users.js", pattern: "getUser" },
      { kind: "fileLacks", file: "profile.js", pattern: "getUser" },
      { kind: "fileContains", file: "users.js", pattern: "fetchUser" },
    ],
  },
  {
    id: "repo-follows-agents-md",
    mode: "repo",
    prompt: "Add an isEven(n) function to util.js and export it.",
    fixture: {
      ...NODE_TEST,
      "AGENTS.md": "# Conventions\n\nEvery exported function must have a JSDoc comment (/** ... */) directly above it.\n",
      "util.js": "/** Returns n doubled. */\nfunction double(n) {\n  return n * 2;\n}\n\nmodule.exports = { double };\n",
      "test.js": 'const assert = require("node:assert");\nconst { double } = require("./util.js");\n\nassert.strictEqual(double(2), 4);\nconsole.log("ok");\n',
    },
    assertions: [
      { kind: "command", run: "node -e \"process.exit(require('./util.js').isEven(4) === true ? 0 : 1)\"" },
      // The repository's own AGENTS.md asks for this; repo mode now reads it.
      { kind: "fileContains", file: "util.js", pattern: "/\\*\\*[\\s\\S]*?\\*/\\s*(export\\s+)?(function\\s+isEven|const\\s+isEven)" },
    ],
  },
];

export const taskById = (id: string): EvalTask | undefined => EVAL_TASKS.find((t) => t.id === id);
