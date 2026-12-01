import { describe, expect, it, vi } from "vitest";

import { apiBase, openPullRequest } from "./github-pr";

const base = {
  repoUrl: "https://github.com/sam/shop.git",
  token: "ghp_test",
  head: "pixe/add-footer",
  base: "main",
  title: "Add a footer",
  body: "Changes",
  draft: false,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("openPullRequest", () => {
  it("opens one and returns its address", async () => {
    const fetchImpl = vi.fn(async () => json(201, { html_url: "https://github.com/sam/shop/pull/7", number: 7 }));
    const pr = await openPullRequest({ ...base, fetchImpl });
    expect(pr).toEqual({ url: "https://github.com/sam/shop/pull/7", number: 7, existing: false });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/sam/shop/pulls");
    expect(JSON.parse(init.body as string)).toMatchObject({ head: "pixe/add-footer", base: "main", draft: false });
    // The token goes in a header, never the URL.
    expect(url).not.toContain("ghp_test");
  });

  it("finds the open one instead of failing when it already exists", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(422, { message: "Validation Failed", errors: [{ message: "A pull request already exists for sam:pixe/add-footer." }] }))
      .mockResolvedValueOnce(json(200, [{ html_url: "https://github.com/sam/shop/pull/3", number: 3 }]));
    const pr = await openPullRequest({ ...base, fetchImpl });
    expect(pr).toEqual({ url: "https://github.com/sam/shop/pull/3", number: 3, existing: true });
    expect(fetchImpl.mock.calls[1][0]).toContain("head=sam%3Apixe%2Fadd-footer");
  });

  it("works from an ssh remote", async () => {
    const fetchImpl = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => json(201, { html_url: "u", number: 1 }));
    await openPullRequest({ ...base, repoUrl: "git@github.com:sam/shop.git", fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.github.com/repos/sam/shop/pulls");
  });

  it("explains each refusal in terms of what to fix", async () => {
    await expect(openPullRequest({ ...base, fetchImpl: async () => json(401, { message: "Bad credentials" }) })).rejects.toThrow(/rejected the token/);
    await expect(openPullRequest({ ...base, fetchImpl: async () => json(403, { message: "Resource not accessible" }) })).rejects.toThrow(/write access/);
    await expect(
      openPullRequest({ ...base, fetchImpl: async () => json(422, { message: "Validation Failed", errors: [{ message: "No commits between main and x" }] }) }),
    ).rejects.toThrow(/No commits between/);
  });

  /*
   * The token in the request is a GitHub token. A repository elsewhere - or a
   * URL pointing at any other server - must never receive it.
   */
  it("never sends the token to a host that is not GitHub", async () => {
    for (const repoUrl of ["https://gitlab.com/sam/shop.git", "https://evil.example/sam/shop.git", "git@bitbucket.org:sam/shop.git"]) {
      const fetchImpl = vi.fn();
      await expect(openPullRequest({ ...base, repoUrl, fetchImpl })).rejects.toThrow(/did not send your GitHub token/);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("uses a GitHub Enterprise server only when it is listed", async () => {
    const repoUrl = "https://github.example.com/sam/shop.git";
    const refused = vi.fn();
    await expect(openPullRequest({ ...base, repoUrl, fetchImpl: refused })).rejects.toThrow(/GITHUB_ENTERPRISE_HOSTS/);
    expect(refused).not.toHaveBeenCalled();

    process.env.GITHUB_ENTERPRISE_HOSTS = "github.example.com";
    try {
      const ok = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => json(201, { html_url: "u", number: 2 }));
      await openPullRequest({ ...base, repoUrl, fetchImpl: ok as unknown as typeof fetch });
      expect(ok.mock.calls[0][0]).toBe("https://github.example.com/api/v3/repos/sam/shop/pulls");
    } finally {
      delete process.env.GITHUB_ENTERPRISE_HOSTS;
    }
  });

  it("refuses to propose the base branch onto itself", async () => {
    const fetchImpl = vi.fn();
    await expect(openPullRequest({ ...base, head: "main", fetchImpl })).rejects.toThrow(/nothing to propose/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("picks the API address for the host", () => {
    expect(apiBase("github.com")).toBe("https://api.github.com");
    expect(apiBase("github.example.com")).toBe("https://github.example.com/api/v3");
  });
});
