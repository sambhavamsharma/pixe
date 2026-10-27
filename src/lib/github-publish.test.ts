import { describe, expect, it } from "vitest";

import { deployLinks, GitHubPublishError, publishToGitHub, repoNameFor } from "./github-publish";

/*
 * Publishing against a fake GitHub that keeps the calls, so the sequence -
 * create or reuse the repository, blobs, a tree that is exactly the export, a
 * commit on the branch head, the ref moved without force - is checked without
 * touching anyone's account.
 */

function fakeGitHub(opts: { exists?: boolean; status401?: boolean } = {}) {
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = url.replace("https://api.github.com", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, path, body });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (opts.status401) return json(401, { message: "Bad credentials" });
    if (path === "/user") return json(200, { login: "sam" });
    if (path === "/user/repos") {
      return opts.exists
        ? json(422, { message: "name already exists on this account" })
        : json(201, { full_name: "sam/ember-oak", html_url: "https://github.com/sam/ember-oak", default_branch: "main" });
    }
    if (path === "/repos/sam/ember-oak") return json(200, { full_name: "sam/ember-oak", html_url: "https://github.com/sam/ember-oak", default_branch: "main" });
    if (path.endsWith("/git/ref/heads/main")) return json(200, { object: { sha: "base" } });
    if (path.endsWith("/git/blobs")) return json(201, { sha: `blob-${calls.length}` });
    if (path.endsWith("/git/trees")) return json(201, { sha: "tree" });
    if (path.endsWith("/git/commits")) return json(201, { sha: "commit" });
    if (path.endsWith("/git/refs/heads/main")) return json(200, {});
    return json(404, { message: "Not Found" });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const files = new Map<string, Buffer | string>([
  ["app/page.tsx", "export default function Page() { return null }"],
  ["public/assets/hero.webp", Buffer.from([1, 2, 3])],
]);

describe("publishing to GitHub", () => {
  it("creates the repository and commits exactly the export on top of its first commit", async () => {
    const gh = fakeGitHub();
    const r = await publishToGitHub({ token: "t", repoName: "Ember & Oak", private: true, files, message: "Publish", fetchImpl: gh.fetchImpl });
    expect(r).toMatchObject({ fullName: "sam/ember-oak", created: true, branch: "main", commitSha: "commit" });

    const create = gh.calls.find((c) => c.path === "/user/repos");
    expect(create?.body).toMatchObject({ name: "Ember-Oak", private: true, auto_init: true });
    const tree = gh.calls.find((c) => c.path.endsWith("/git/trees"));
    expect((tree?.body?.tree as { path: string }[]).map((t) => t.path)).toEqual(["app/page.tsx", "public/assets/hero.webp"]);
    expect(tree?.body).not.toHaveProperty("base_tree");
    expect(gh.calls.find((c) => c.path.endsWith("/git/commits"))?.body).toMatchObject({ parents: ["base"] });
    expect(gh.calls.at(-1)).toMatchObject({ method: "PATCH", body: { sha: "commit", force: false } });
  });

  it("publishes again to a repository that already exists", async () => {
    const gh = fakeGitHub({ exists: true });
    const r = await publishToGitHub({ token: "t", repoName: "ember-oak", private: false, files, message: "Publish", fetchImpl: gh.fetchImpl });
    expect(r.created).toBe(false);
    expect(gh.calls.some((c) => c.path === "/repos/sam/ember-oak")).toBe(true);
  });

  it("says when the token is rejected", async () => {
    const gh = fakeGitHub({ status401: true });
    await expect(publishToGitHub({ token: "bad", repoName: "x", private: true, files, message: "m", fetchImpl: gh.fetchImpl })).rejects.toThrow(
      GitHubPublishError,
    );
  });

  it("makes names GitHub accepts", () => {
    expect(repoNameFor("Café — Ember & Oak!")).toBe("Cafe-Ember-Oak");
    expect(repoNameFor("***")).toBe("pixe-site");
  });

  it("links to hosts that deploy from the repository", () => {
    const links = deployLinks("https://github.com/sam/ember-oak");
    expect(links.netlify).toBe("https://app.netlify.com/start/deploy?repository=https%3A%2F%2Fgithub.com%2Fsam%2Fember-oak");
  });
});
