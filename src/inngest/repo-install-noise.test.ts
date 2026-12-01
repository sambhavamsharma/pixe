import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { tempDir } from "@/test/helpers";
import { commitAll, getChangedFiles, runCheckCommands, type RepoWorkspace } from "./repo-workspace";

/*
 * Installing dependencies to run a repository's checks is the harness's doing,
 * not the agent's. Pixe Bench caught it: a repo with no lockfile got a
 * package-lock.json from `npm install`, and the run reported - and committed -
 * it as the agent's change. A repo that does not ignore node_modules would
 * have had every installed file staged the same way.
 */
function nodeRepoWithoutLockfile(): RepoWorkspace {
  const dir = tempDir("install-noise");
  const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: dir, stdio: "pipe" });
  // A local dependency, so the install creates node_modules without the network.
  fs.mkdirSync(path.join(dir, "dep"));
  fs.writeFileSync(path.join(dir, "dep", "package.json"), JSON.stringify({ name: "dep", version: "1.0.0" }));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node -e \"process.exit(0)\"" }, dependencies: { dep: "file:./dep" } }),
  );
  // Deliberately no .gitignore and no lockfile.
  git("init -q -b main");
  git("config user.email t@t.test");
  git("config user.name t");
  git("add -A");
  git('commit -q -m "first"');
  git("checkout -q -b pixe/change");
  return { projectId: "p", dir, posixDir: dir.split(path.sep).join("/"), branch: "pixe/change", baseBranch: "main" };
}

describe("dependency installs are not the agent's change", () => {
  it("leaves no lockfile and no node_modules in the diff or the commit", async () => {
    const ws = nodeRepoWithoutLockfile();

    const [outcome] = await runCheckCommands(ws, ["npm test --silent"]);
    expect(outcome.passed).toBe(true);
    expect(fs.existsSync(path.join(ws.dir, "node_modules"))).toBe(true);

    expect(await getChangedFiles(ws)).toEqual([]);
    expect((await commitAll(ws, "nothing")).committed).toBe(false);
    // The repository's own files were not edited to achieve this.
    expect(fs.existsSync(path.join(ws.dir, ".gitignore"))).toBe(false);
    expect(fs.existsSync(path.join(ws.dir, "package-lock.json"))).toBe(false);
  }, 180_000);

  it("still reports the agent's real edits alongside the install", async () => {
    const ws = nodeRepoWithoutLockfile();
    fs.writeFileSync(path.join(ws.dir, "sum.js"), "module.exports = (a, b) => a + b;\n");
    await runCheckCommands(ws, ["npm test --silent"]);
    expect(await getChangedFiles(ws)).toEqual(["sum.js"]);
  }, 180_000);
});
