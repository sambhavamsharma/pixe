import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { tempDir } from "@/test/helpers";
import { pushBranch, type RepoWorkspace } from "./repo-workspace";

/*
 * The GitHub token may only go to GitHub. The push reads `origin` at push
 * time, so a remote the agent changed mid-run - repository contents are
 * untrusted - is covered by the same check.
 */
function repoWithOrigin(origin: string): RepoWorkspace {
  const dir = tempDir("push");
  const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: dir, stdio: "pipe" });
  git("init -q -b main");
  git("config user.email t@t.test");
  git("config user.name t");
  fs.writeFileSync(path.join(dir, "a.txt"), "a");
  git("add -A");
  git('commit -q -m "first"');
  git("checkout -q -b pixe/change");
  git(`remote add origin ${origin}`);
  return { projectId: "p", dir, posixDir: dir.split(path.sep).join("/"), branch: "pixe/change", baseBranch: "main" };
}

describe("pushBranch and the GitHub token", () => {
  for (const origin of ["https://gitlab.com/sam/shop.git", "https://attacker.example/sam/shop.git"]) {
    it(`does not hand the token to ${new URL(origin).host}`, async () => {
      const ws = repoWithOrigin(origin);
      const result = await pushBranch(ws, "ghp_must_not_leave", "pixe/change");

      expect(result.pushed).toBe(false);
      expect(result.detail).toMatch(/did not send your GitHub token/);
      // Refused before the credential helper is written, so the token never
      // reached the disk either.
      expect(fs.existsSync(path.join(ws.dir, ".git", "pixe-askpass.sh"))).toBe(false);
    }, 60_000);
  }
});
