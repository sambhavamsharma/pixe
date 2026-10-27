/**
 * Publish a generated site to a GitHub repository of the user's own, through
 * the REST API - no git binary, no clone, no token on a command line.
 *
 * Why GitHub rather than one more host: once the code is in a repository, any
 * host deploys it from there - Netlify and Cloudflare Pages build a Next.js
 * app from a connected repo, and so does Vercel - and the user keeps the code
 * whatever happens to Pixe. The token is the one Settings already holds for
 * repo mode.
 *
 * The first publish creates the repository (initialised, so the Git Data API
 * has a branch to commit on); later publishes add a commit with the current
 * files. The commit's tree is exactly the export: a file deleted from the
 * site disappears from the repository too.
 */

const API = "https://api.github.com";

export class GitHubPublishError extends Error {}

export interface PublishInput {
  token: string;
  repoName: string;
  private: boolean;
  description?: string;
  files: Map<string, Buffer | string>;
  message: string;
  /** For tests. */
  fetchImpl?: typeof fetch;
}

export interface PublishResult {
  url: string;
  fullName: string;
  branch: string;
  commitSha: string;
  created: boolean;
}

/** A repository name GitHub accepts, from a project name. */
export function repoNameFor(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 90);
  return slug || "pixe-site";
}

export async function publishToGitHub(input: PublishInput): Promise<PublishResult> {
  const f = input.fetchImpl ?? fetch;
  const call = async <T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; data: T }> => {
    const res = await f(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${input.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok && !okStatuses.includes(res.status)) {
      const why = (data as { message?: string }).message ?? `HTTP ${res.status}`;
      if (res.status === 401) throw new GitHubPublishError("GitHub rejected the token. Check it in Settings.");
      if (res.status === 403) throw new GitHubPublishError(`GitHub refused: ${why}. The token needs the "repo" scope (or Contents and Administration write for a fine-grained token).`);
      throw new GitHubPublishError(`GitHub: ${why}`);
    }
    return { status: res.status, data };
  };

  const name = repoNameFor(input.repoName);
  const { data: user } = await call<{ login: string }>("GET", "/user");

  let created = false;
  let repo: { full_name: string; html_url: string; default_branch: string; size?: number };
  const createRes = await call<typeof repo>(
    "POST",
    "/user/repos",
    { name, private: input.private, description: input.description?.slice(0, 300), auto_init: true },
    [422],
  );
  if (createRes.status === 422) {
    // Already there: publish to it again, as long as it is this user's.
    repo = (await call<typeof repo>("GET", `/repos/${user.login}/${name}`)).data;
  } else {
    created = true;
    repo = createRes.data;
  }

  const branch = repo.default_branch || "main";
  // A just-created repository can take a moment before its first commit is readable.
  let head: { object: { sha: string } } | null = null;
  for (let attempt = 0; attempt < 6 && !head; attempt++) {
    const r = await call<{ object: { sha: string } }>("GET", `/repos/${repo.full_name}/git/ref/heads/${branch}`, undefined, [404, 409]);
    if (r.status === 200) head = r.data;
    else await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
  }
  if (!head) throw new GitHubPublishError(`The repository ${repo.full_name} has no ${branch} branch to publish on.`);

  const tree: { path: string; mode: string; type: string; sha: string }[] = [];
  for (const [path, content] of [...input.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const buffer = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const { data: blob } = await call<{ sha: string }>("POST", `/repos/${repo.full_name}/git/blobs`, {
      content: buffer.toString("base64"),
      encoding: "base64",
    });
    tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }

  const { data: newTree } = await call<{ sha: string }>("POST", `/repos/${repo.full_name}/git/trees`, { tree });
  const { data: commit } = await call<{ sha: string }>("POST", `/repos/${repo.full_name}/git/commits`, {
    message: input.message,
    tree: newTree.sha,
    parents: [head.object.sha],
  });
  await call("PATCH", `/repos/${repo.full_name}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });

  return { url: repo.html_url, fullName: repo.full_name, branch, commitSha: commit.sha, created };
}

/**
 * Where to deploy a published repository from. Netlify's deploy link imports
 * the repository and builds it (its Next.js runtime handles server routes);
 * Cloudflare Pages connects from its dashboard and suits static sites, since
 * a server-rendered Next.js app needs its adapter there.
 */
export function deployLinks(repoUrl: string) {
  return {
    netlify: `https://app.netlify.com/start/deploy?repository=${encodeURIComponent(repoUrl)}`,
    cloudflare: "https://dash.cloudflare.com/?to=/:account/workers-and-pages/create/pages",
    vercel: `https://vercel.com/new/clone?repository-url=${encodeURIComponent(repoUrl)}`,
  };
}
