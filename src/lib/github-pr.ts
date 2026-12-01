import { githubSlug } from "@/inngest/repo-workspace";
import { isGitHubHost, notGitHubMessage } from "@/lib/github-hosts";

/**
 * Opening a pull request from a branch Pixe pushed.
 *
 * Repo mode used to stop at the push and hand over GitHub's compare page, so
 * the last step was always a trip to GitHub. This is that step - but only
 * when the user asks for it: a pull request notifies collaborators and can
 * trigger their CI, which no run should do on its own.
 */

export class PullRequestError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "PullRequestError";
  }
}

export interface PullRequest {
  url: string;
  number: number;
  /** True when it already existed and was found, rather than opened now. */
  existing: boolean;
}

/** api.github.com for github.com; /api/v3 on the same host for GitHub Enterprise. */
export function apiBase(host: string): string {
  return host.toLowerCase() === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;
}

export async function openPullRequest(args: {
  repoUrl: string;
  token: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  fetchImpl?: typeof fetch;
}): Promise<PullRequest> {
  const f = args.fetchImpl ?? fetch;
  const remote = githubSlug(args.repoUrl.trim());
  if (!remote) {
    throw new PullRequestError("This repository is not on GitHub, so Pixe cannot open a pull request for it.");
  }
  // Before anything is sent: the token in the header below is a GitHub token.
  if (!isGitHubHost(remote.host)) {
    throw new PullRequestError(notGitHubMessage(remote.host));
  }
  if (args.head === args.base) {
    throw new PullRequestError(`The branch is the base branch (${args.base}); there is nothing to propose.`);
  }

  const api = `${apiBase(remote.host)}/repos/${remote.slug}`;
  const headers = {
    Authorization: `Bearer ${args.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };

  const res = await f(`${api}/pulls`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: args.title.slice(0, 250),
      head: args.head,
      base: args.base,
      body: args.body.slice(0, 60_000),
      draft: args.draft,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (res.status === 201) {
    const pr = (await res.json()) as { html_url: string; number: number };
    return { url: pr.html_url, number: pr.number, existing: false };
  }

  const detail = await res.text().catch(() => "");
  let message = "";
  try {
    const parsed = JSON.parse(detail) as { message?: string; errors?: { message?: string }[] };
    message = [parsed.message, ...(parsed.errors ?? []).map((e) => e.message)].filter(Boolean).join(": ");
  } catch {
    message = detail.slice(0, 200);
  }

  /*
   * Already open for this branch: GitHub refuses a second one with 422. The
   * one that exists is what the user wanted, so find it instead of erroring.
   */
  if (res.status === 422 && /already exists/i.test(message)) {
    const owner = remote.slug.split("/")[0];
    const list = await f(`${api}/pulls?state=open&head=${encodeURIComponent(`${owner}:${args.head}`)}`, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (list.ok) {
      const open = (await list.json()) as { html_url: string; number: number }[];
      if (open[0]) return { url: open[0].html_url, number: open[0].number, existing: true };
    }
  }

  if (res.status === 401) throw new PullRequestError("GitHub rejected the token. Update it in Settings.", 401);
  if (res.status === 403 || res.status === 404) {
    throw new PullRequestError(
      "GitHub would not open it - the token needs pull request write access to this repository" +
        (message ? ` (${message})` : "") +
        ".",
      res.status,
    );
  }
  if (res.status === 422) {
    throw new PullRequestError(
      `GitHub refused the pull request${message ? `: ${message}` : ""}. Is the branch pushed, with commits the base does not have?`,
      422,
    );
  }
  throw new PullRequestError(`GitHub answered ${res.status}${message ? `: ${message}` : ""}.`, res.status);
}
