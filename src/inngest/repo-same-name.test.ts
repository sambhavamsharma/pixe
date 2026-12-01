import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { tempDir } from "@/test/helpers";
import { sameNamedFiles, type RepoWorkspace } from "./repo-workspace";

/*
 * Told to fix sum.js, a small model wrote a new src/sum.js and left the bug
 * alone (Pixe Bench, repo-bugfix). writeFile now asks before creating a second
 * file with an existing file's name; this is the lookup it asks with.
 */
function repo(files: Record<string, string>): RepoWorkspace {
  const dir = tempDir("same-name");
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: dir, stdio: "pipe" });
  git("init -q -b main");
  git("config user.email t@t.test");
  git("config user.name t");
  git("add -A");
  git('commit -q -m "first"');
  return { projectId: "p", dir, posixDir: dir.split(path.sep).join("/"), branch: "main", baseBranch: "main" };
}

describe("sameNamedFiles", () => {
  const ws = repo({ "sum.js": "x", "lib/text.js": "y", "a/index.ts": "", "b/page.tsx": "" });

  it("finds the existing file a new path would duplicate", async () => {
    expect(await sameNamedFiles(ws, "src/sum.js")).toEqual(["sum.js"]);
    expect(await sameNamedFiles(ws, "./text.js")).toEqual(["lib/text.js"]);
  }, 30_000);

  it("says nothing when the path itself exists - that is an overwrite, not a copy", async () => {
    expect(await sameNamedFiles(ws, "sum.js")).toEqual([]);
  }, 30_000);

  it("says nothing for a genuinely new name, or one projects always repeat", async () => {
    expect(await sameNamedFiles(ws, "src/product.js")).toEqual([]);
    expect(await sameNamedFiles(ws, "c/index.ts")).toEqual([]);
    expect(await sameNamedFiles(ws, "app/about/page.tsx")).toEqual([]);
  }, 30_000);
});
