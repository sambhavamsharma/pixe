# Pixe

**Describe it. Pixe builds it - and then checks that it works.**

Pixe is an open-source, local-first agent harness for building software with
language models. It runs on your own machine, with your own models: Ollama on
your GPU, or any OpenAI-compatible cloud provider. It has three modes:

| Mode | What it does |
|---|---|
| **Chat** | A conversation, with web research and answers grounded in documents you upload. |
| **Website** | Builds a multi-page Next.js site in a sandbox, with a live preview you can point at and edit. Apps that store records get a generated backend: database, API routes, pages and tests. |
| **Repo** | Changes an existing Git repository on a new branch and runs the repository's own tests. Once the change passes, it pushes that branch (when a GitHub token is set). Opening the pull request is one click. |

The idea that runs through all three: **the model proposes, code decides.**
Success is not the model saying "done". It is `tsc` passing, every route
answering 200, a real browser loading each page without console errors,
accessibility checks, a production build, and the repository's own test suite.
When a check fails, a bounded repair loop tries to fix it and rolls the change
back on disk if it did not help.

## What is in the box

- **Verification and repair:**
  - static checks
  - every route requested
  - in-browser runtime, link, form and accessibility checks
  - an isolated `next build`
  - acceptance tests derived from your request
  - snapshot → repair → re-verify → roll back
- **Taste engine:** a design brief written in code before any model runs (style, type pairing, motion, anti-cliché rules), then a vision model reviews screenshots of the result.
- **Key pool and failover:** several keys per provider, rotated when one is rate-limited or rejected. Keys are rested across processes, checked before a build starts, and Pixe offers a local model when every cloud key is dead.
- **Tool-call repair:** malformed tool-call JSON from small models is repaired before the agent framework sees it.
- **Repo guardrails:**
  - checks are run before and after the change, so the run tells you what it broke and what was already broken
  - dependency installs never show up as the agent's change
  - a new file named like an existing one is questioned before it is written
- **Runs survive restarts:** builds run in a worker process with a job queue, and interrupted runs are detected and can be resumed.
- **Profiles:** several people on one computer, each with their own projects, settings and keys.
- **Sharing:** a public preview link through a Cloudflare quick tunnel (opt-in, `cloudflared` required), or export a site as a standalone project.
- **Pixe Bench:** a reproducible benchmark that runs real tasks end to end and scores them mechanically (see below).

## Quick start

Requirements:
- **Node.js 20+.** Developed on 24.
- **Git.** On Windows you need **Git for Windows**, which provides the bash Pixe runs commands with.
- **A model:**
  - [Ollama](https://ollama.com) with a model that can call tools, or
  - a key for OpenRouter, OpenAI, Anthropic, or any OpenAI-compatible endpoint.

```bash
git clone https://github.com/sambhavamsharma/pixe.git
cd pixe
cp .env.example .env
npm install
npx prisma db push
npm run pixe
```

Open <http://127.0.0.1:3001>, then go to **Settings** to choose a provider and
add keys. `npm run pixe` builds Pixe and starts it with a separate worker
process. For working on Pixe itself, use `npm run dev`.

Optional extras:
- `npx playwright install chromium` turns on the in-browser checks and screenshot reviews.
- [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) turns on public share links.
- A `GITHUB_TOKEN` (or the token field in Settings) lets repo mode push branches and open pull requests.

Every setting is listed in [`.env.example`](.env.example).

## Security model

Pixe runs code a model wrote, on your machine. It is built around that:

- **Local mode, the default, has no sign-in and answers this computer only.** The server and every preview listen on `127.0.0.1`, and requests for any other host are refused. Opening previews to your network takes `PIXE_PREVIEW_HOST=0.0.0.0`. Opening them to the internet takes an explicit tunnel.
- **Child processes never inherit Pixe's environment.** Previews, sandbox commands, repo scripts and export checks run without its database URL, keys or tokens.
- **The GitHub token is only ever sent to GitHub hosts.** It is checked at push time, so a remote the agent changed mid-run cannot receive it.
- **Nothing is published or deployed without a click.** Repo mode pushes only the new branch it worked on, never the base branch, and only once the checks pass. Pull requests, deploys and public links are always your click. The agent itself cannot push or open pull requests.

Deploying Pixe for other people needs Clerk sign-in: `NEXT_PUBLIC_PIXE_AUTH=clerk` plus Clerk's keys.

## Pixe Bench

```bash
npm run bench                                   # every task, on the default local model
npm run bench -- --only chat                    # a mode, or task ids
npm run bench -- --provider openrouter --model <id> --key <key>
```

Each task runs the real pipeline against a throwaway database, then scores the
result mechanically. For example:
- Does the site answer 200?
- Does every link lead somewhere?
- Did Pixe's own verification pass?
- Do the repository's tests pass when run independently?

Results are written to [`bench/results/`](bench/results).

Results so far, all on one machine with a 6 GB GPU (GTX 1660 SUPER), local
models at 8k context:

| Mode | Model | Passed | Notes |
|---|---|---|---|
| Chat | `qwen3:4b` | 3 / 3 | |
| Repo | `qwen2.5-coder:7b` | 1 / 2 | Bug fix passes consistently; the feature task varies run to run |
| Website | `qwen3:4b` | 0 / 1 | Only the landing-page task has been run |

Every failure is recorded in a trace (`.traces/`), and most of the fixes that
got repo mode passing came from reading them. Results for larger local and
cloud models are welcome as pull requests.

## Development

```bash
npm run dev          # Pixe on http://127.0.0.1:3000, with an in-process worker
npm test             # Vitest
npx tsc --noEmit
npm run lint
```

[`CONTEXT.md`](CONTEXT.md) is the full technical handoff: architecture, every
subsystem, the data model, configuration, known traps and open issues.

## License

[MIT](LICENSE)
