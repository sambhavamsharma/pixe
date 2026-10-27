# Pixe — Complete Project Context

**Read this first if you are picking up this project.** It is a handoff document: what Pixe is, how to run it, where everything lives, how each part works, what is half-finished, what is dead, and which traps will cost you a day if nobody warns you.

Companion documents:
- [`PIXE-RESEARCH-CONTEXT.md`](PIXE-RESEARCH-CONTEXT.md) — academic framing: contributions, related work, failure taxonomy, evaluation status. Read that if you are writing about the system.
- [`taste-engine.md`](taste-engine.md) — the Taste Engine's own design doc, with step-by-step guides for adding a style or tuning a heuristic.

This document is operational. Everything in it was read from the codebase, not recalled; every number was measured.

---

## Contents

1. [What Pixe is](#1-what-pixe-is)
2. [Quickstart](#2-quickstart)
3. [The mental model](#3-the-mental-model)
4. [Repository map](#4-repository-map)
5. [Control flow, end to end](#5-control-flow-end-to-end)
6. [Subsystems](#6-subsystems)
7. [Data model](#7-data-model)
8. [Configuration reference](#8-configuration-reference)
9. [Codebase conventions](#9-codebase-conventions)
10. [Traps — read before debugging anything](#10-traps--read-before-debugging-anything)
11. [Current state: done, half-done, dead](#11-current-state-done-half-done-dead)
12. [Recipes for common changes](#12-recipes-for-common-changes)
13. [Debugging recipes](#13-debugging-recipes)
14. [Testing](#14-testing)
15. [What to do next](#15-what-to-do-next)

---

## 1. What Pixe is

A Next.js application that generates, critiques and maintains web applications using multiple LLM agents. It has three modes:

| Mode | What it does | Output |
|---|---|---|
| **chat** | Plain conversation; optionally answers questions about uploaded documents | Messages |
| **website** | Builds a new multi-page Next.js app from a prompt, in a sandbox, with live preview | A running site + downloadable archive + optional Vercel deploy |
| **repo** | Changes an existing Git repository across multiple messages | A branch, a diff, and an integration report |

**The distinguishing design choice:** design judgement and correctness criteria are *externalised into deterministic code* rather than hoped for from model weights. There is a 1,705-line "Taste Engine" that decides what a site should look like before any model runs, a vision model that reviews screenshots against that decision, and a per-user memory of components earlier builds produced.

**The operating constraint:** it targets **zero API cost** — local Ollama models, lexical retrieval instead of embeddings, free image sources. This explains several designs that would otherwise look odd.

**The honest caveat:** the configured model is `pixe-qwen3:4b`. A 4B model cannot author sophisticated interactions no matter how precisely instructed. The architecture is the work; the output ceiling is the model's. Do not judge the system's design by what 4B produces.

### Scale

- 117 commits
- ~21,600 lines of hand-written TypeScript/TSX across 181 files (excluding generated Prisma client and vendored shadcn/ui)
- 94 tests in 14 files, all passing
- 16 distinct LLM roles across the three modes, 9 of them router-selected inside agent networks

---

## 2. Quickstart

### Prerequisites

- **Node.js** (v24 in use)
- **Git Bash** at `C:/Program Files/Git/bin/bash.exe` — the local sandbox routes agent commands through it so the Linux-style commands agents emit work on Windows. Override with `PIXE_BASH`.
- **Ollama**, with at least:
  ```bash
  ollama pull qwen2.5vl:7b
  ```
  plus a tool-calling text model. The project uses a custom Modelfile:
  ```bash
  ollama create pixe-qwen3:4b -f ollama/pixe-qwen3-4b.Modelfile
  ```

### Run it

The simplest path, which also starts Ollama if it is not running:

```bash
./start-pixe.bat
```

Or manually:

```bash
npm run dev -- -p 3001
```

Then open http://localhost:3001.

**Ollama must be running separately.** There is no other backend process — Next.js serves the UI, the tRPC API and the agent pipeline from one process.

### First-time setup

```bash
npm install
npx prisma db push
npx prisma generate
```

**Use `prisma db push`, never `prisma migrate dev`.** The migration history's `migration_lock.toml` says `postgresql` while the schema says `sqlite`, so `migrate dev` fails with P3019. The project has always used `db push`.

### Verify your changes

```bash
npx tsc --noEmit -p tsconfig.json
```

```bash
npx vitest run
```

```bash
npx next lint
```

**`npx next build` does not complete.** It compiles successfully and passes type validation, then fails prerendering `/_not-found` because `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is commented out in `.env` (Clerk runs keyless in development). Pre-existing. Use it to check compilation, and ignore the prerender failure.

---

## 3. The mental model

If you internalise one thing, make it this:

> **The agent is not trusted to know what good looks like, and it is not trusted to know whether it succeeded.**
>
> Before any model runs, deterministic code decides the visual direction and writes it into the prompt. After the model runs, deterministic code checks whether the site compiles and every route returns 200. A vision model then looks at a screenshot and names specific fixes. Each layer can fail safely and the build still completes.

Three corollaries that explain most of the architecture:

1. **Routing is deterministic, not model-chosen.** An `if`-chain over network state picks the next agent. With a model-chosen router and a small model, the network failed to terminate.
2. **Knowledge is injected, not offered as a tool** — usually. Seven of the Taste Engine's eight retrieval functions are consumed at prompt-build time, because a router turn spent asking for text you could just hand over is wasted. The exceptions are deliberate and documented (§6.4).
3. **Nothing in the quality pipeline may fail a build.** Taste resolution, asset scouting, visual critique, component harvest — every one returns a safe default on failure. This is correct for robustness and is also why a feature can run inert for weeks without anyone noticing (§10, T1).

---

## 4. Repository map

```
D:\pixe
├── .env                      Config. Read §8 — several values are traps.
├── .local-sandbox/           Local execution substrate (gitignored)
│   ├── template/             Pristine create-next-app + shadcn project
│   ├── projects/<slug>/      One workspace per project, node_modules junctioned
│   ├── ports.json            projectId-slug → preview port, persisted
│   └── scaffold.log          How the template was created
├── .uploads/                 Runtime image uploads (gitignored)
├── .critiques/               Visual-critique screenshots (gitignored)
├── docs/
│   ├── PIXE-CONTEXT.md       This file
│   ├── PIXE-RESEARCH-CONTEXT.md
│   └── taste-engine.md
├── ollama/                   Modelfiles (set context window — see §10, T8)
├── prisma/schema.prisma      9 models, SQLite
├── start-pixe.bat            Starts Ollama if needed, then the dev server
├── vitest.config.mts         Note the postcss short-circuit — see comment
└── src/
    ├── agent/                The pipelines (4,360 lines)
    ├── lib/                  Logic, mostly pure and tested (3,913 + subdirs)
    ├── inngest/              Execution substrate (1,751 lines)
    ├── modules/              Feature slices: server procedures + UI
    ├── app/                  Next.js App Router pages and API routes
    ├── components/ui/        Vendored shadcn/ui primitives
    ├── trpc/                 Router registration, client/server setup
    ├── generated/            Prisma client — DO NOT EDIT, regenerated
    └── middleware.ts         Clerk auth + a Permissions-Policy header
```

### `src/agent/` — the pipelines

| File | Lines | What it is |
|---|---|---|
| `index.ts` | ~140 | **Start here.** Mode dispatch + API-key failover loop |
| `run-website-task.ts` | ~1,560 | Website pipeline: 5 networked agents + 4 outside |
| `run-task.ts` | ~1,100 | Repo pipeline: 4 networked agents + 2 outside |
| `run-chat-task.ts` | ~180 | Chat: 1 agent + document retrieval |
| `taste-agent.ts` | 261 | Optional LLM refinement of the Design Direction |
| `taste-prompt.ts` | 110 | Taste prompt construction |
| `taste-tools.ts` | 25 | `critiqueDesign` — the one taste function exposed as a tool |
| `visual-critique-loop.ts` | ~190 | Screenshot → critique → refine → verify → rollback |
| `asset-scout.ts` | 128 | Real photography resolution |
| `component-source.ts` | 313 | 21st.dev (3 hand-wrapped tools) + Componentry registry |
| `component-memory-tools.ts` | ~95 | `findSavedComponent`, attached only when memory is non-empty |

### `src/lib/` — logic

| File | Lines | What it is |
|---|---|---|
| `taste/` | 1,705 | The Taste Engine, 10 modules — see §6.3 |
| `visual-critique/` | 314 | `screenshot.ts` (Playwright), `vision-client.ts` (raw fetch) |
| `documents.ts` | 578 | BM25 document retrieval — see §6.6 |
| `component-memory.ts` | ~280 | Harvest, classify, score, retrieve components |
| `critique-store.ts` | ~105 | Critique round persistence; screenshots to disk |
| `project-archive.ts` | ~225 | `collectProjectFiles` + zip |
| `deploy.ts` | ~190 | Vercel deployment |
| `routes.ts` | ~80 | Static routes from files (handles route groups) |
| `conversation.ts` | ~60 | `CONVERSATION_INPUT` + message ordering — **read the comment** |
| `tool-schema.ts` | ~40 | `toolParams()`, throws on optional fields |
| `file-content.ts` | ~230 | Write-time guards, stylesheet-import repair |
| `spec-detect.ts` | ~110 | Detects an already-complete specification |
| `run-context.ts` | ~270 | Live progress, cancellation, run-active tracking |
| `net-guard.ts` | ~60 | SSRF guard |
| `model.ts` | ~190 | Model factory, token cap, vision detection |
| `providers.ts` | ~240 | 6 providers, config resolution |
| `key-pool.ts` | ~90 | Multi-key failover with cooldowns |
| `provider-throttle.ts` | — | Request pacing and retry |
| `limits.ts` | 10 | `MAX_PROMPT_CHARS = 60_000` |
| `db.ts` | 10 | Prisma singleton (both named and default export) |

### `src/inngest/` — execution substrate

Named for historical reasons; see §11 on the Inngest runtime not being used.

| File | Lines | What it is |
|---|---|---|
| `sandbox.ts` | 858 | Per-project workspaces, ports, dev servers, self-healing |
| `repo-workspace.ts` | 857 | Clone, diff, integration checks, branch push |
| `utils.ts` | 36 | `getSandbox()`, agent-kit output helpers |

### `src/modules/` — feature slices

Each is `server/procedures.ts` (tRPC) and/or `ui/`:

`attachments`, `components` (the saved-component gallery), `home`, `messages`, `projects`, `settings`, `taste`.

### `src/app/` — routes

Pages: `/`, `/projects/[projectId]`, `/settings`, `/components`, `/sign-in`, `/sign-up`.

API routes: `api/trpc/[trpc]`, `api/uploads` + `api/uploads/[name]`, `api/documents`, `api/critiques/[name]`, `api/projects/[projectId]/download`, `api/connectors/fetch`.

### `src/prompt*.ts` — system prompts

`prompt-website.ts` (569 lines, the largest), `prompt.ts` (176, repo mode + title/response), `prompt-chat.ts` (77).

---

## 5. Control flow, end to end

### 5.1 Entry

Everything starts at `runProjectTask` in `src/agent/index.ts`. It:

1. Installs the provider throttle.
2. Clears progress and any stale cancel flag; marks the run active.
3. **Deliberately does not clear the previous run's files** — a run that died on a rate limit has usually written real work, and the sandbox still holds it.
4. Reads the project's mode and dispatches to one of three runners.
5. Wraps the run in a key-failover loop: if the provider rejects a key (rate limit, out of credits, revoked), that key is rested and the task retries on the next. Attempts are capped at the number of keys.
6. `finally` marks the run finished, however it ended — so the UI stops spinning.

### 5.2 Website pipeline, in order

```
 1. Resolve provider config (Settings row → env → provider defaults)
 2. Detect spec mode (isPrescriptiveSpec) — if true, skip steps 3, 9, 10
 3. Taste Engine: resolve Design Direction (deterministic) + optional LLM refine
       cached on Project.designDirection, keyed by designDirectionHash
 4. Asset Scout (if UNSPLASH_ACCESS_KEY) — download real photos into sandbox
 5. Create sandbox: ensure workspace, reset app dir, start dev server,
       health-check against the pristine template
 6. Record sandboxUrl immediately (so the preview is live while building)
 7. Agent network loop, deterministic router:
       planning → scaffold → code → [qa if build failing, ≤6 tries] → design
 8. Final verification: tsc + HTTP 200 on every discovered route
 9. Visual Critique Loop (outside the network, 0–3 rounds)
10. Harvest components (only if verification passed)
11. Generate title + reply; persist Fragment
```

### 5.3 The router

In `run-website-task.ts` around line 1305. Reading it is the fastest way to understand the pipeline:

```ts
if (isCancelled(projectId)) return;                   // cooperative stop
if (<planning not done> && ENABLE_PLAN_PASS) return planningAgent;
if (<scaffold not done>) return scaffoldAgent;
if (!data.codingDone) return codeAgent;
if (data.buildPassed !== true) {
  if ((data.qaTries ?? 0) < QA_ATTEMPT_LIMIT) return qaAgent;  // limit 6
  return codeAgent;
}
if (ENABLE_DESIGN_PASS && !specMode && (!isFollowUp || tasteChanged)
    && !data.designDone) return designAgent;
return;                                               // done
```

Note the follow-up logic: on an ordinary follow-up the design pass is skipped (the user asked for one thing to change, not a redesign), **unless** the taste profile changed — editing the style and sending any message re-runs design and visual critique without replanning or rescaffolding.

### 5.4 Verification

`runVerification()` is the single source of truth, shared by the agent's `verifyApp` tool and the final server-side gate:

1. `npx tsc --noEmit`, output truncated to 6,000 chars.
2. Discover routes: `find app -name 'page.tsx'`, excluding dynamic segments.
3. `curl` each route; anything other than 200 is recorded as broken.
4. Confirm `app/page.tsx` is no longer the starter page — the untouched template compiles and returns 200, so tsc+HTTP alone would pass a build that produced nothing.
5. Confirm the root layout still imports the stylesheet (see §10, T3).
6. On failure, append the tail of the dev-server log — that is where the actual compile error is.

---

## 6. Subsystems

### 6.1 Agent inventory

**Website (9 LLM roles).** Networked: `planning-agent`, `scaffold-agent`, `code-agent`, `qa-agent`, `design-agent`. Outside: `taste-agent`, `visual-refinement-agent`, `fragment-title-generator`, `response-generator`.

**Repo (6).** Networked: `explore-agent`, `plan-agent`, `edit-agent`, `integration-agent`. Outside: `title-generator`, `response-generator`.

**Chat (1).** `chat-agent`.

**Not agents** (stated because conflating these inflates the count): the router, the Taste Engine's retrieval functions, the Asset Scout, the cliché detector, verification, document retrieval. All deterministic code.

### 6.2 Why agents outside the network matter

Anything in the network consumes a turn from `AGENT_MAX_ITER` (40). Title generation, response writing, taste refinement and visual refinement all run **outside** it, each with its own small budget. This is why the visual critique loop can run 2 rounds × 6 iterations without starving the build.

### 6.3 The Taste Engine

Pipeline:

```
TasteInput  (style keys, blend weights, 4 sliders 0–100, free text, industry, audience)
    ↓ resolveDesignDirection()   — pure, total, cannot fail
DesignDirection  (narrative, typography, palette, layout, shape, imagery, motion,
                  signatureComponents, motionSpec, antiPatterns)
    ↓ buildDesignSystem()
DesignSystem  (type scale, spacing, radius, shadow, component recipes, animation)
    ↓ composeDesignBrief()
Design Brief  (≤3,200 chars of prompt text; default is 3,140)
```

Seven styles: `cinematic` (the default), `editorial`, `swiss`, `brutalist`, `luxury`, `organic`, `futuristic`. Nine global anti-patterns. Seven regex cliché detectors.

**The two fields that matter most** — and the single most useful thing to understand about this subsystem:

```ts
signatureComponents?: string[];   // named, buildable patterns
motionSpec?: { easing, duration, trigger };
```

Every other field describes *how a result should feel*. Such a brief gets followed faithfully and still produces a heading, three cards and a footer, because "layered depth and purposeful motion" is a description of an outcome, not an instruction. `signatureComponents` names things you can actually build ("spotlight card whose border lights up radially following the cursor, driven by CSS variables set on mouse move"), and they are rendered under the only line in the brief that says what to build:

> `Build these where the content suits them (not all of them, every time):`

Carried through from the **dominant style only**. Blending two styles' component vocabularies gives you a page doing both and committing to neither.

### 6.4 Inject vs. tool — the rule and its exceptions

**The rule:** hand the agent what it needs in the prompt; do not make it spend a turn asking.

| Knowledge | Mechanism | Why |
|---|---|---|
| Design Brief, 7 retrieval functions | Injected | Free; a turn asking for it is wasted |
| `critiqueDesign` | Tool, `design-agent` only | Re-querying *mid-build* genuinely informs: did the flag clear? |
| Component sources (21st.dev, Componentry) | Tools | External, query-dependent, can't be prefetched |
| `findSavedComponent` | Tool, **only when memory is non-empty** | Source is large and mostly irrelevant to any one build; but a tool that can only answer "nothing found" burns a turn to learn nothing |

### 6.5 Visual Critique Loop

Lives in `src/agent/visual-critique-loop.ts`. Runs outside the network, 0–3 rounds:

1. `resolveVisionModel` — tries `visionModel`, `codingModel`, `reasoningModel`, matching a regex of vision-capable families. **Returns null and skips everything if none match** (§10, T1).
2. Playwright screenshot of the live preview.
3. Run cliché detectors; pass the flags as prior evidence.
4. Vision call demanding strict JSON `{ verdict, issues: [{ description, fix, severity }] }`.
5. `ship` or zero issues ⇒ done.
6. Otherwise `visual-refinement-agent` applies the top 5 issues by severity, ≤6 iterations.
7. Re-verify. **If the refinement broke the build, discard it and keep the previous files.**

Every failure path returns last-known-good files with a `skippedReason`, never throws.

**Verdict parsing is deliberately lenient.** `qwen2.5vl:7b` returned `{"verdict": "cat", "issues": []}` on the first real call. Strict enum parsing threw the whole round away. The verdict is now derived from the issue list when not stated usably — but `null` is still returned when *neither* is usable, because an empty `{}` must not read as approval.

**Provenance:** every round is persisted to `CritiqueRound` (screenshot filename, verdict, issues, outcome), recorded *before* refinement is attempted so evidence survives a throw. Shown in the UI as a strip under the preview.

### 6.6 Document retrieval

`src/lib/documents.ts`, 578 lines, no embeddings and no API key.

- Extraction: `unpdf` (PDF, per-page), `mammoth` (DOCX), plain text.
- Chunking: 1,100 chars with 180 overlap, **structure-aware** — heading detection, table-row detection, splits on headings, flushes at section boundaries.
- Scoring: BM25, `k1 = 1.5`, `b = 0.75`. Headings indexed twice so a matching section title boosts.
- Context budget: 12,000 chars.

Three behaviours that needed specific work:

- **`splitQuestions()`** decomposes a message containing several questions; each is retrieved for independently and merged. A batch of questions gets answered as a batch.
- **`isOverviewQuestion()`** uses a residue test: strip meta-terms ("summarise", "topics", "what is in") and see if any content terms remain. If not, return a spread across the document rather than a lexical match.
- **A spread fallback guarantees an attached document is never unused.** "breif me the topics" originally retrieved zero passages — every term a stop word or typo — and the model then correctly said no document was provided, which reads as the upload having failed.

### 6.7 Sandbox

`SANDBOX_PROVIDER` picks `local` or `e2b`. Both implement:

```ts
interface PixeSandbox {
  sandboxId: string;
  internalPort: number;
  setTimeout(ms): Promise<void> | void;
  getHost(port): string;
  files: { write; writeBinary; read };
  commands: { run };
}
```

Agents are written against `/home/user`; the local provider remaps it.

**Per-project workspaces.** `.local-sandbox/projects/<slug>/`, each with its own port and log. `node_modules` is a junction to the template's, so a workspace costs kilobytes.

**Ports are persisted and must never move.** The preview URL is stored on the project row; a moved port would point saved URLs at nothing — or at another project's site. `ports.json` is keyed by the **slug**, not the raw project id, so port and directory agree by construction.

**`MAX_LIVE_PREVIEWS` (default 3)** caps concurrent dev servers with LRU reaping. Never reaps a workspace mid-build — a server reaped during a build fails that build's route checks for reasons nothing in its logs explains. The "is it building?" probe is *injected* via `setBuildActivityProbe` because `run-context` knows nothing about sandboxes and the reverse import would be circular.

**Three self-healing mechanisms**, each added after a specific failure: `healStylesheetPackages` (packages `globals.css` imports, plus `framer-motion`, `tailwind-merge`, `clsx`, `lucide-react`), `healSharedLib` (`lib/utils.ts`, the `cn()` helper), and `resetAppDir` (overwrites in place — see §10, T2).

### 6.8 Repo mode and integration checks

`runIntegrationChecks` in `repo-workspace.ts` exists because **a run can finish green and still leave a branch nobody can merge.** In order:

1. Half-finished operations — `.git/MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`. First, because everything below would be misleading.
2. Unmerged index entries.
3. Conflict markers in file contents (text extensions, size-bounded).
4. Mergeability: `git merge-tree --write-tree --name-only <ours> FETCH_HEAD`. Exit 1 means conflicts; output is tree oid, then conflicted paths, then a blank line before git's commentary. Work is committed first, because `merge-tree` compares commits.
5. The repo's own checks, diffed against a **baseline** so pre-existing lint failures are not blamed on the change.

`mergeUntested` is reported honestly when the base branch could not be fetched.

**Pushing:** `pushBranch` uses `GIT_ASKPASS` so the token never appears in `argv` or `.git/config`. Never pushes to the base branch; never force-pushes.

### 6.9 Component memory

Harvests `app/components/*.tsx` after a build that **verified**. Excludes `app/page.tsx` (a page), `components/ui/` (unmodified shadcn), files under 200 or over 8,000 chars, and files with no capitalised export. Classifies into 12 kinds by **ordered** regex signals — order matters, because almost everything contains a heading and an early `hero` check would swallow the rest. Deduplicated by SHA-1 of source.

Retrieval weights: kind exact +10, name +6, summary +2, source +1, per-reuse +0.5 (capped 3), **pinned +5**. Zero score ⇒ not returned, so pinning never surfaces an unrelated component.

Gallery at `/components`: filter by kind, view source, pin, delete. Pinning is not cosmetic — it outranks usage, so a pinned component is what the next build is handed.

### 6.10 Providers

Six: `ollama`, `openrouter`, `openai`, `foundry`, `anthropic` (native adapter), `custom`. Three roles (`reasoning`, `coding`, `utility`) plus optional `vision`. Resolution: Settings row → env → provider defaults.

**A subtle guard:** env overrides are only consulted when the selected provider *matches* the one the environment was configured for. Otherwise an Ollama id like `qwen3:4b` would be sent to OpenRouter, which wants `qwen/qwen-2.5-coder-32b-instruct`.

**Key pooling:** newline-separated pools, per-rejection-type cooldowns. `pickKey` returns the first non-resting key; if all are resting one is returned anyway, so you get a real provider error rather than a confusing empty key.

### 6.11 Export and deploy

`collectProjectFiles` was split out of `buildProjectArchive` so download and deploy are assembled by **one code path** — divergence would show up as "the download works but the deployed site is broken".

The archive is a standalone installable project: template + written files + everything under `app/` when the workspace holds it (catching terminal-created files) + referenced public assets + `package.json` with `missingDependencies()` added + a README with photo attribution. `.env*` excluded at the walk.

Deploy is **Vercel only, deliberately**: Vercel's API takes a source tree and runs the Next.js build. Netlify's zip endpoint wants a pre-built static site, so Next.js there means connecting a Git repo — a different feature. Upload is by SHA-1 digest to `/v2/files` (200 stored, 409 already-present, both fine), then `POST /v13/deployments`. Sequential on purpose; concurrent uploads get rate-limited.

---

## 7. Data model

9 Prisma models, SQLite. **SQLite has no enums** — all enumerations are strings with documented valid values.

| Model | Key fields | Notes |
|---|---|---|
| `Project` | `mode`, `repoUrl`, `baseBranch`, `liveFiles`, `liveProgress`, `liveSandboxUrl`, `tasteInput`, `designDirection`, `designDirectionHash` | The three `live*` columns carry in-flight state so the UI is never a bare spinner |
| `Message` | `role` (USER/ASSISTANT), `type` (RESULT/ERROR), `content` | |
| `Fragment` | `files` (JSON), `diff`, `branch`, `commitSha`, `sandboxUrl`, `assetManifest`, `checksPassed`, `checksOutput` | One per finished run; `messageId` unique |
| `ActivityEvent` | `phase`, `label`, `detail` | Append-only progress trace, polled by the client |
| `Document` | `kind`, `chars`, `text`, `chunks` (JSON) | Uploaded document for retrieval |
| `SavedComponent` | `kind`, `summary`, `source`, `styleKey`, `deps`, `sourceHash`, `pinned`, `usedCount` | `@@unique([userId, sourceHash])` |
| `CritiqueRound` | `round`, `screenshot`, `verdict`, `issues` (JSON), `outcome` | Visual review provenance |
| `Settings` | `provider`, `baseUrl`, `apiKeys`, 3 model roles, `visionModel`, `githubToken`, `vercelToken` | Tokens never returned to the client |
| `Usage` | `points`, `expire` | **Dead** — see §11 |

### The live-state columns

Worth understanding because they are the reason the UI feels responsive during a multi-minute build:

- `liveFiles` — path→contents of files written *so far this run*. A `Fragment` only exists once the run finishes, so without this the Files tab has nothing for several minutes.
- `liveProgress` — `{ turn, max, startedAt }`. Turn count is the only honest progress measure an agent loop has; `startedAt` is what makes an estimate possible.
- `liveSandboxUrl` — recorded on sandbox creation, not at run end, so the preview shows the site being built.

---

## 8. Configuration reference

Complete list. Traps marked ⚠.

| Variable | Current | Effect |
|---|---|---|
| `DATABASE_URL` | absolute `file:` path | ⚠ **Must be absolute.** A relative SQLite path resolves differently at CLI vs. runtime — you get two databases |
| `MODEL_PROVIDER` | `ollama` | Provider |
| `REASONING_MODEL` / `CODING_MODEL` / `UTILITY_MODEL` | `pixe-qwen3:4b` | Role models. Must support tool calling |
| `VISION_MODEL` | `qwen2.5vl:7b` | ⚠ **Must name a vision model or the entire critique loop silently skips** |
| `AGENT_MAX_ITER` | 40 | Network turn budget |
| `AGENT_MAX_TOKENS` | 8192 | ⚠ Per-call cap. Was 3000, which silently forced a compact prompt and was a direct cause of sites looking basic |
| `ENABLE_PLAN_PASS` | `true` | ⚠ **Inconsistent — see below** |
| `ENABLE_DESIGN_PASS` | `true` | Design agent; roughly doubles LLM calls |
| `ENABLE_TASTE_ENGINE` | unset (`true`) | Gates the *optional LLM refinement only*; the deterministic path always runs |
| `ENABLE_VISUAL_CRITIQUE` | unset (`true`) | The critique loop |
| `VISUAL_CRITIQUE_ROUNDS` | unset (2) | Clamped 0–3 |
| `VISUAL_REFINEMENT_MAX_ITER` | unset (6) | Per-round refinement budget |
| `SANDBOX_PROVIDER` | `local` | `local` or `e2b` |
| `SANDBOX_PORT` | 3100 | Preview port base; workspaces take 3100, 3101, … |
| `MAX_LIVE_PREVIEWS` | unset (3) | Concurrent dev servers |
| `PIXE_BASH` | unset | Defaults to `C:/Program Files/Git/bin/bash.exe` |
| `NEXT_PUBLIC_APP_URL` | localhost | Server-side tRPC calls |
| `PROVIDER_MIN_INTERVAL_MS` | 250 | Gap between model calls. 4500 suits a ~15 rpm free tier |
| `PROVIDER_MAX_RETRIES` | unset | Retry count |
| `UNSPLASH_ACCESS_KEY` | unset | Enables the Asset Scout |
| `MAX_SCOUTED_ASSETS` | unset | Asset cap |
| `TWENTYFIRST_API_KEY` | set | Enables 21st.dev component search |
| `GITHUB_TOKEN` / `VERCEL_TOKEN` | unset | Env fallbacks for per-user tokens |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` | **commented out** | ⚠ Keyless mode. Why `next build` cannot finish |
| `INNGEST_DEV` | 1 | **Dead** — the Inngest runtime is not used |
| `FREE_CREDITS` / `PRO_CREDITS` | 100000 | **Dead** — nothing reads them |

### ⚠ The `ENABLE_PLAN_PASS` inconsistency

`.env` sets `ENABLE_PLAN_PASS=true`, directly above its own comment:

> *"Planning helps strong models but breaks tool calling in small local ones. Off while running Ollama; turn on for a capable cloud model."*

`MODEL_PROVIDER=ollama`. The code comment records the measurement: with `llama3.1:8b`, the coder wrote **6 files when it ran first and 0 once a planner had spoken** — the plan in the conversation made it answer in prose instead of calling tools.

**So the current config contradicts both its own comment and the measured finding.** Either set it to `false` for local runs, or verify that `pixe-qwen3:4b` behaves differently from `llama3.1:8b` here. This is the first thing to check if a local build writes no files.

---

## 9. Codebase conventions

Match these; the codebase is consistent about them.

**Comments say *why*, not *what*.** This is the strongest convention here and the reason the code is navigable. A comment explains the failure that motivated the code:

```ts
/*
 * Overwrite the template's own files in place, and delete only what the last
 * run generated on top of them.
 *
 * Clearing the directory's contents wholesale ... meant app/layout.tsx
 * vanished for a moment while a dev server was watching it. That leaves the
 * App Router with no root: Next falls back to the pages-router error page and
 * then answers 500 for every request, on every later build, long after the
 * file is back.
 */
```

When you fix something non-obvious, record the failure in a comment. The next person — or the next agent — needs the reason, not the restatement.

**Feature slices.** `src/modules/<feature>/{server/procedures.ts, ui/}`. Add a router to `src/trpc/routers/_app.ts`.

**tRPC.** `protectedProcedure` for anything user-scoped. Scope by `userId` **in the same statement as the write** (`updateMany`/`deleteMany` with `where: { id, userId }`), leaving no check-then-write window.

**Secrets never reach the client.** The settings query reports `hasGithubToken` / `hasVercelToken`, never the value. An omitted field keeps what is stored; an empty string clears it; the dialog sends nothing unless the user typed something.

**Tool schemas.** Always `toolParams()` from `src/lib/tool-schema.ts`. It throws at construction on an optional field, turning a provider rejection into a development-time error.

**Quality features never fail a build.** Wrap in try/catch, log a warning, return a safe default.

**Paths are validated before use.** `resolveLocalPath`, `resolveInRepo`, `workspaceSlug` — resolve, then verify containment.

**Tests cover pure logic.** Vitest, `src/**/*.test.ts`, node environment. Test the *property*, not the bound (§10, T6).

---

## 10. Traps — read before debugging anything

### T1 — A feature can be fully implemented, correctly logging, and never run

The visual critique loop was dead in the default configuration for its entire life until recently. `resolveVisionModel` returned `null` because all three model roles were text-only, and every build logged one line and skipped the whole loop.

**This is the dominant failure class in this codebase.** "Never fail the build" error handling is correct for robustness and excellent at hiding outages. When something seems not to work, first establish whether it *ran*. Grep the activity log for its phase; check its config preconditions.

### T2 — Never delete a file a dev server is watching

Deleting `app/layout.tsx` under a running watcher leaves the App Router with no root. Next falls back to the pages-router error page and then returns **500 for every request on every later build**, long after the file is back. Overwrite in place.

### T3 — The correct thing fails and the broken thing works

Agents sometimes dropped `import "./globals.css"` from the root layout. The site compiled, returned 200, and rendered completely unstyled — invisible to tsc and HTTP checks. Repairing it then exposed the real bug: `tw-animate-css` missing from `node_modules` makes **Turbopack panic rather than report a missing module**:

```
Vc<FileSystemPath>("").join("../../node_modules/tw-animate-css/...") leaves the filesystem root
```

So the site that *correctly* imported its stylesheet crashed while the one that forgot served happily. Fixed on three levels: repair on write **and** on restore from a fragment (a fragment predating the guard would faithfully reproduce an unstyled site), check the invariant in verification, heal missing packages.

### T4 — Message ordering in agent-kit is backwards for conversations

agent-kit assembles `prompt.concat(history)`. For an agent looping in a network that is right — "history" means results so far. For a conversation it is backwards: the previous assistant reply ends up last, so the model answers the *previous* message. Observed: "ireland maybe?" got a generic reply, and the next message got "Ireland's a great choice!".

Use `conversationMessages()` and `run(CONVERSATION_INPUT, { state })` together. They live in one module for this reason.

**Testing note:** a two-turn test cannot detect this. You need ≥3 turns.

### T5 — OpenAI strict function calling forbids optional fields

Every property must be in `required`. Zod `.optional()` breaks strict mode; `.nullable()` works. agent-kit's default, from its compiled source: `strict: typeof t.strict !== "undefined" ? t.strict : Boolean(t.parameters)` — any tool with parameters is strict. Use `toolParams()`.

### T6 — Bound tests pass on silently truncated output

The Design Brief test asserted `length <= BUDGET`. A truncated string satisfies that, so the brief shipped at exactly the cap, cut mid-word (`- indigo/violet/pu…`), and the test was green. Assert the property that matters: `expect(brief.endsWith("…")).toBe(false)`.

### T7 — A composed prompt can contradict itself

`GLOBAL_ANTI_PATTERNS` forbade "indigo/violet/purple gradient backgrounds or buttons" while the default style's accent was "indigo to violet". No individual fragment was wrong. Composed prompts need contradiction checks.

### T8 — Ollama silently truncates prompts to 4096 tokens

The default context window is 4096. A build prompt exceeds it and is truncated without warning — the agent then writes nothing, for no visible reason. The Modelfiles in `ollama/` exist to raise this. If you add a model, create it from a Modelfile that sets the context window; do not `ollama pull` and use it directly.

### T9 — Strict parsing of small-model output converts partial success into total loss

`qwen2.5vl:7b` answered `{"verdict": "cat", "issues": [...]}`. Strict enum parsing discarded a perfectly usable issue list. Derive the strict field from the informative one — while preserving the distinction between "no answer" and "approval".

### T10 — "Already exists" is success, not failure

`git branch <name>` failing with "already exists" was treated as an error and the agent looped. The first fix counted it as satisfied but had an early return that skipped the push, so the branch existed locally and was never published. Idempotent operations need their success-on-repeat path tested.

### T11 — Pre-existing failures get blamed on the agent

Repo mode measures a baseline (`ensureBaseline`) before editing, so lint errors that were already there are not attributed to the change.

### T12 — Prisma and the test harness

- Use `prisma db push`, never `migrate dev` (provider mismatch in `migration_lock.toml`).
- **Vitest does not load `.env`.** A test touching the database needs `DATABASE_URL` passed explicitly. A test that fails with "Environment variable not found: DATABASE_URL" is a harness problem, not a code problem — this exact confusion cost real time once.
- `src/generated/` is the Prisma client. Do not edit it; `npx prisma generate` overwrites it.

### T13 — Development-process hazards

Recorded because they are reproducible, not incidental:

- **Batch-save patch scripts discard earlier successful work.** A script calling `save()` only at the end means a later failing edit silently throws away every earlier successful one. Save immediately inside each edit.
- **Shell heredocs mangle escape sequences** — `\n` and backslashes get corrupted in patch content. Use line-range replacement or a dedicated edit tool when content has escapes.
- **Stale `tsconfig.tsbuildinfo` hides real type errors.**
- **Check whether the test is wrong before the code.** A `component-memory` test asserted `null` for `const Nav = () => {}; export default Nav;` — a legitimate pattern. The code was right.

---

## 11. Current state: done, half-done, dead

### Working and verified

Mode dispatch and key failover · Taste Engine (deterministic + optional LLM) · 5-agent website network · 4-agent repo network · chat with document retrieval · per-project sandboxes with ports and self-healing · mechanical verification · integration checks with merge-conflict detection · branch push with safe token handling · cancellation and resume · archive export · Vercel deploy · visual critique with provenance · component memory with curation · route switcher · SSRF guard · 94 passing tests.

### Half-finished or unverified

| Thing | State |
|---|---|
| **Durability** | `step.run` is a pass-through stub: `run: async (_id, fn) => fn()`. The call sites document intended durability boundaries but **nothing is durable** — a crashed run is lost. Resume is reconstructed from DB state, not step replay |
| **End-to-end generation in this config** | No complete build observed. Component harvest and the critique loop are verified by unit test and data-path probe, not by a finished run |
| **Gallery and critique panel rendering** | Both behind auth; never visually verified |
| **Production build** | Compiles and type-checks; fails prerendering `/_not-found` on the missing Clerk key |
| **`ENABLE_PLAN_PASS`** | Set `true` against its own comment and the measured finding (§8) |
| **Quality measurement** | None. No human evaluation, no ablation, no baseline. See `PIXE-RESEARCH-CONTEXT.md` §17 |

### Dead — vestigial from an earlier architecture

Confirmed by grep; safe to remove, but verify before deleting:

| Thing | Evidence |
|---|---|
| **Inngest runtime** | No `serve()` route, no `inngest/next` import. `INNGEST_DEV=1` does nothing. `src/inngest/` is named for history, not current use |
| **`rate-limiter-flexible`** | A dependency, never imported anywhere in `src/` |
| **`Usage` Prisma model** | Referenced only inside the generated client, never in application code |
| **`FREE_CREDITS` / `PRO_CREDITS`** | Set in `.env`, read nowhere |

The branch name — `feat/repo-agent-pivot` — explains this: the project pivoted and the metering/durability scaffolding was left behind.

### Housekeeping

- **`README.md` is still the `create-next-app` default.** A real gap for a submitted project.
- **`_tmp_latest.mts`** sits untracked and un-gitignored in the repo root, containing a hardcoded database path and a Clerk user id. Delete or ignore it.
- **`.local-sandbox/app`** and **`.local-sandbox/workspace-owner`** are orphaned by the per-project workspace refactor and can be deleted.
- `.critiques/`, `.uploads/`, `.local-sandbox/` are gitignored.

---

## 12. Recipes for common changes

### Add a design style

`src/lib/taste/style-library.ts` — add a `StyleDefinition` with `key`, `label`, `summary`, `characteristics`, `typography`, `colorTendency`, `layoutTendency`, `shapeLanguage`, `motionPhilosophy`, `imageryDirection`, `avoid`, `goesWellWith`.

**Include `signatureComponents` and `motionSpec`.** Without them the style describes a feeling and produces an ordinary page.

Note the convention: per-style `avoid` entries are **hyphenated keys** (`"centered-hero-with-two-buttons"`); `GLOBAL_ANTI_PATTERNS` are prose. Both are printed verbatim as brief bullets.

Then add a typography pairing in `typography-pairings.ts`, and check for contradictions against `GLOBAL_ANTI_PATTERNS` (§10, T7). `docs/taste-engine.md` has the full walkthrough.

### Add a cliché detector

`src/lib/taste/anti-cliche.ts` — a `code`, `description`, `severity` and a regex over file contents. Add a case to `anti-cliche.test.ts`. It is picked up automatically by the design prompt, the `critiqueDesign` tool and the vision call.

### Add a model provider

`src/lib/providers.ts` — add to `PROVIDERS` and `PROVIDER_INFO` (label, description, `local`, `needsApiKey`, `defaultBaseUrl`, `hint`, `recommended`, per-role `defaults`). If it is not OpenAI-compatible, add an adapter in `src/lib/model.ts` (see the `anthropic` branch). Add vision-capable model patterns to `VISION_CAPABLE_MODEL_RE`.

### Add an agent to the website network

In `run-website-task.ts`: `createAgent({ name, description, system, model, tools })`, add a state field for its completion, add a branch to the router in the right order, and give it a prompt section in `prompt-website.ts`.

**Consider whether it belongs outside the network instead.** Anything that does not need to interleave with other agents should run outside, where it costs no turns from `AGENT_MAX_ITER`.

### Add a tRPC procedure

`src/modules/<feature>/server/procedures.ts`, `protectedProcedure`, zod input. Scope by `ctx.auth.userId` in the write statement. Register the router in `src/trpc/routers/_app.ts`.

### Add a Prisma model

Edit `prisma/schema.prisma`, then:

```bash
npx prisma db push --skip-generate && npx prisma generate
```

### Store a runtime file

Follow `.uploads/` and `.critiques/`: write to a dot-directory at the project root (**not** `public/`, which is a build-time snapshot and does not reliably serve runtime writes), serve through an API route with a **strict filename regex** (shape-matching rules out traversal), and gitignore the directory. If the file belongs to a project, check **ownership** in the route, not just authentication.

---

## 13. Debugging recipes

### A build produced no files

1. Check `ENABLE_PLAN_PASS` (§8). With a small model, a planner speaking first makes the coder answer in prose.
2. Check the model's context window (§10, T8) — Ollama truncates to 4096 by default and the agent then writes nothing silently.
3. Check `AGENT_MAX_TOKENS`; too low forces a compact prompt.
4. Read the activity log for the project — phases are recorded as they happen.

### The preview is 500 or blank

1. `.local-sandbox/projects/<slug>/dev-server.log` — the actual compile error is there, not in the HTTP status.
2. Look for the Turbopack panic in §10, T3 (missing package, not a missing module error).
3. Check the stylesheet import in `app/layout.tsx`.
4. A permanently-500 server is usually wedged (§10, T2); `ensureServer(pristine)` restarts it when the template page itself does not return 200.

### The visual critique never runs

Establish whether it *ran* (§10, T1). `VISION_MODEL` must name a vision-capable model. The activity log says `"No vision-capable model configured"` when it skipped. Check `CritiqueRound` rows for the project.

### Chat replies are one turn behind

§10, T4. Verify with **three or more** turns.

### A tool call is rejected by the provider

§10, T5. Almost always an optional field in a tool schema. `toolParams()` should have caught it at construction.

### Which port is a project on?

`.local-sandbox/ports.json`, keyed by slug. Workspaces are `.local-sandbox/projects/<slug>/`.

### Useful inspection commands

```bash
npx prisma studio
```

```bash
cat .local-sandbox/ports.json
```

```bash
tail -50 .local-sandbox/projects/*/dev-server.log
```

---

## 14. Testing

```bash
npx vitest run
```

94 tests, 14 files, node environment, `src/**/*.test.ts`.

| File | Tests | Covers |
|---|---|---|
| `component-memory.test.ts` | 15 | Export detection, classification order, deps, scoring, pinning precedence |
| `taste/anti-cliche.test.ts` | 9 | The seven detectors |
| `spec-detect.test.ts` | 9 | Prescriptive-spec signals |
| `taste/resolve.test.ts` | 8 | Blend resolution, sliders, anti-pattern union |
| `routes.test.ts` | 8 | Route groups, dynamic segments, ordering, labels |
| `visual-critique/vision-client.test.ts` | 7 | Verdict derivation, empty-object rejection, severity defaults |
| `taste/prompt-compose.test.ts` | 6 | Budget, non-truncation, component naming, de-duplication |
| `taste/design-system.test.ts` | 6 | Token derivation |
| `taste/retrieval.test.ts` | 6 | Retrieval functions |
| `taste/style-library.test.ts` | 5 | Library invariants |
| `taste/asset-scout.test.ts` | 4 | Asset planning |
| `project-archive.test.ts` | 4 | `missingDependencies`, referenced public files |
| `deploy.test.ts` | 4 | Upload exclusions (`.env` at any depth) |
| `model.test.ts` | 3 | Model id parsing, vision capability |

**Coverage is concentrated on pure logic.** Agent behaviour, network routing and end-to-end generation are untested — the principal gap.

**`vitest.config.mts` short-circuits PostCSS discovery** (`css: { postcss: { plugins: [] } }`). Without it Vite finds the app's Tailwind v4 config, whose string-plugin format only Next's own loader understands, and fails. Do not remove it.

**Vitest does not load `.env`** (§10, T12).

---

## 15. What to do next

### If the goal is a working demo

1. **Set `ENABLE_PLAN_PASS=false`** and run a real website build end to end. Nothing in this system has been observed completing a full build in this configuration, and that is the biggest unknown.
2. **Watch for the three new features** during that build: the visual review strip under the preview, the page dropdown once more than one page is written, and the library icon for saved components (empty until a build finishes with every route rendering).
3. **Write a real `README.md`.**
4. **Delete `_tmp_latest.mts`** — it contains a hardcoded DB path and a Clerk user id and is not gitignored.

### If the goal is a stronger project

1. **Run checkpoints and revert.** Snapshot the workspace per run, show a per-run diff, revert in one click. `project-archive.ts` already does the file-walking. Makes iteration safe, which is what makes people iterate.
2. **Accessibility and performance critique loop.** Playwright is already installed. axe-core plus basic Lighthouse metrics, fed through the same refinement step the visual critique uses — no API key, no vision model, and it works on a 4B model because the findings are mechanical rather than aesthetic. "Generates sites that pass accessibility checks" is a far stronger claim than "looks good."
3. **Brand kit per project.** Upload a logo, extract a palette, seed `TasteInput`. The engine already accepts that shape.

### If the goal is a research paper

See `PIXE-RESEARCH-CONTEXT.md` §17. The decisive experiment is an ablation study over a fixed prompt corpus: `{no brief, brief without signatureComponents, full brief} × {no critique, critique} × {no memory, memory}`, with objective metrics (build success, routes rendering, cliché flag counts, Lighthouse, distinct-layout rate) plus blind human pairwise preference — and the same corpus run on a frontier model to quantify how much of the gap the architecture closes.

The failure taxonomy (that document's §16) is publishable material on its own and needs no further work.

### Cleanup, low risk

Remove the dead Inngest/metering scaffolding (§11) — or adopt the real Inngest runtime, since the `step.run` boundaries already exist and that would make runs genuinely durable.

---

## Document provenance

Compiled by reading the codebase: `package.json`, `prisma/schema.prisma`, every agent module, the Taste Engine, `sandbox.ts`, `repo-workspace.ts`, `middleware.ts`, `vitest.config.mts`, `start-pixe.bat`, `.env` (values redacted), the full configuration surface, and the test suite. Line counts, test counts, model identifiers and configuration defaults were measured. Dead code was confirmed by grep across `src/`.

Design rationale is quoted or paraphrased from in-code comments, which in this codebase consistently record *why* rather than *what* — the single most valuable property of the source, and worth preserving.
