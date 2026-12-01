/**
 * Where a GitHub token may be sent: GitHub, and nowhere else.
 *
 * The push used to hand the token (through GIT_ASKPASS) to whatever https
 * remote the workspace had. So a GitLab or Bitbucket repository received the
 * user's GitHub token on every push - and since the remote is read at push
 * time, and repository contents are untrusted, an instruction planted in a
 * repo that got the agent to run `git remote set-url origin https://...`
 * would have had the next push deliver the token to that server.
 *
 * github.com always qualifies. A GitHub Enterprise server has its own
 * hostname that cannot be recognised by looking at it, so it must be listed
 * in GITHUB_ENTERPRISE_HOSTS (comma-separated) - never inferred from a URL.
 */
export function isGitHubHost(host: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const name = host.trim().toLowerCase().replace(/:\d+$/, "");
  if (!name) return false;
  if (name === "github.com" || name === "www.github.com") return true;
  const enterprise = (env.GITHUB_ENTERPRISE_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return enterprise.includes(name);
}

/** What to tell the user when a remote is not one the token may go to. */
export function notGitHubMessage(host: string): string {
  return (
    `The remote is ${host}, not GitHub, so Pixe did not send your GitHub token to it. ` +
    `Push over ssh, or - for a GitHub Enterprise server - add its hostname to GITHUB_ENTERPRISE_HOSTS.`
  );
}
