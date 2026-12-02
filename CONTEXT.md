# Pixe — Context Pack

> Self-contained context for an engineer or AI agent picking up this repository.
> Verified against the working tree on **2026-10-22**, updated **2026-10-23** for the fix-and-verify engine and the backend builder (branch `feat/repo-agent-pivot`, HEAD `0b4484a`, all of it uncommitted).
> Everything below was read from the code, `.env`, or the local SQLite DB, and the numbers were measured, not recalled.
> If this file and the code disagree, the code wins. Fix this file when that happens.

---

## 0. TL;DR

- **What it is:** one Next.js 15 app that serves the UI, the tRPC API **and** the agent pipeline from a single process. It runs LLM agent networks (`@inngest/agent-kit`) in three modes:
  - **chat**: a conversation, plus Q&A over uploaded documents.
  - **website**: builds a multi-page Next.js site in a sandbox with a live preview.
  - **repo**: changes an existing Git repo, verifies the change, and pushes a branch.
- **Core idea:** design judgement and success criteria live in **deterministic code**, not in the model.
  - Before any model runs, a "Taste Engine" writes a design brief.
  - Mechanical checks decide success: `tsc`, HTTP 200 on every route, and a real-browser runtime check.
  - Afterwards, a vision model critiques screenshots.
- **Hard constraint: zero API cost.** That means local Ollama or free OpenRouter models, lexical (BM25) retrieval with no embeddings, and keyless image sources. This explains many odd-looking choices.
- **Routing is a hand-written `if`-chain, not a model.** Agents signal that a phase is done by printing sentinel tags (`<task_summary>`, `<scaffold_ready>`, …).
- **Fix-and-verify engine (§7.12).** Every website build ends with a structured, persisted verification:
  - static checks, every route, real-browser runtime/console/request/link/form checks, axe accessibility, an isolated `next build`, and spec-derived acceptance tests;
  - then a bounded repair loop that snapshots, repairs, re-verifies and **rolls back on disk** anything that did not help.
  - Download and deploy are gated on the result, on the server.
- **Backend builder (§7.14).** A request for an app that stores records gets a validated **app spec** and a deterministically generated Prisma + SQLite data layer, validated API routes, CRUD pages, optional local email/password auth, SSRF-guarded REST integrations and its own test suite. The build agents design around it.
- **Runs happen in a worker process** (§7.19): the web server only queues `Job` rows, so restarting it no longer kills a build, and a restarted worker picks interrupted jobs up again. The paragraph below describes the runners themselves.
- **Runs are in-process async loops.** The Inngest *runtime* is not used, despite the `src/inngest/` folder name. Each run now has a persisted `Run` row with its stages; a run a restart killed is detected and reported as interrupted with a Resume (§7.15). This is recovery by detection, **not** crash-safe replay. Cancelling is cooperative.
- **Child processes never get Pixe's environment** (`src/lib/child-env.ts`): sandbox commands, previews, repo scripts and export checks run without Pixe's `DATABASE_URL`, keys or tokens (T17).
- ⚠ **Roughly half the system is uncommitted** (§1). Commit it before doing anything risky.
- ⚠ **Nothing in the quality pipeline is allowed to fail a build**, so a feature can silently never run. When debugging, first ask whether it ran at all, and check the activity log.

---

## 1. Current state (snapshot 2026-10-22)

### Git
- 117 commits. The main branch is `main`; work happens on `feat/repo-agent-pivot`.
- **Uncommitted:**
  - 38 tracked files are modified (+10.5k/−7k lines, including the regenerated Prisma client).
  - About **9,250 lines sit in untracked files**:
    - the whole Taste Engine (`src/lib/taste/`, `src/agent/taste-*`)
    - visual critique (`src/agent/visual-critique-loop.ts`, `src/lib/visual-critique/`, `src/lib/critique-store.ts`, `/api/critiques`)
    - component memory and sources, the asset scout, spec mode, `model-capabilities`, deploy/download, the browser runtime check
    - the `/settings` and `/components` pages, and `docs/`
  - **A `git clean` or `git checkout .` would destroy all of it.**

### Health
- `npx tsc --noEmit -p tsconfig.json --incremental false`: clean.
- Unit and integration tests: **341 tests in 44 files** (2026-11-21), all passing (`npx vitest run`, which now excludes the `_build`/`_watch` harnesses and `*.e2e.test.ts`). The end-to-end suite runs separately (§13).
- `next build` was not re-run for this snapshot: a Pixe dev server was running from the same `.next` directory, and a build would have overwritten it. Earlier notes say it compiles and type-checks, then fails prerendering `/_not-found` because the Clerk keys are commented out (Clerk runs keyless in dev).

### Active model configuration
The `Settings` row in `prisma/dev.db` overrides `.env`. It currently holds:

| Field | Value |
|---|---|
| provider | `openrouter` (`https://openrouter.ai/api/v1`), API key pool set |
| reasoning / coding / utility | `nvidia/nemotron-3-super-120b-a12b:free, nvidia/nemotron-3.5-lightning:free, qwen/qwen3.8-27b:free` (a comma list is OpenRouter's in-request fallback chain) |
| vision | `nvidia/nemotron-3.5-super-vl:free` |
| githubToken / vercelToken | set / not set |

- `.env` says `MODEL_PROVIDER=ollama` with `pixe-qwen3:4b`. Those values are only defaults, and they are **ignored while Settings names a different provider** (§7.8).
- As of 2026-09-22 the OpenRouter account was on the free tier: 50 free-model requests a day, and paid models fail on credits. Check with `GET https://openrouter.ai/api/v1/key` (field `free_model_daily_requests`).
- The dev machine has a GTX 1660 SUPER with 6 GB VRAM. Local models cannot carry the build modes:
  - `qwen3:4b` at 8k context runs fully on the GPU, but often never reaches a tool call.
  - `qwen3:8b` only fits at 4k context.
  - Chat mode works locally (about 10 s per reply).

### What has actually happened (row counts in the DB)

| Mode | Projects | Successful runs | Errors | Other |
|---|---|---|---|---|
| chat | 22 | 39 | 3 | |
| repo | 16 | 5 | 12 | |
| website | 40 | 7 | 31 | 1 cancelled |

- The last successful website build was on **2026-09-25**. Typical website errors: the provider was overloaded or returned 429/402, "Failed to parse JSON with backticks", or "40 turns without finishing and wrote no files".
- `SavedComponent` has **0 rows** and `CritiqueRound` has **0 rows**.
  - The critique loop has run once (2026-09-25) and stopped at "Could not capture a screenshot".
  - So component memory and visual critique are unit-tested but **have never been seen working end to end**.
- On 2026-10-17 the `_build.test.ts` harness ("Ember & Oak") was started four times. None finished; the furthest reached turn 9 of 40, while writing pages.

---

## 2. Stack

| Layer | Choice |
|---|---|
| Framework | Next.js 15.3.4 (App Router, Turbopack dev), React 19, TypeScript 5.9 |
| API | tRPC 11 + TanStack Query 5, superjson |
| Auth | Clerk (`@clerk/nextjs`), keyless mode in dev |
| DB | Prisma 6.19 + **SQLite** (`prisma/dev.db`); client generated into `src/generated/` |
| Agents | `@inngest/agent-kit` 0.13 (agents, tools, networks), zod 4 schemas |
| UI | Tailwind v4, shadcn/ui (vendored in `src/components/ui/`), framer-motion, `shaders` (hero background) |
| Sandbox | Local per-project Next.js workspaces (default), or E2B (`@e2b/code-interpreter`) |
| Browser | Playwright (screenshots, runtime-error check) |
| Docs/RAG | `unpdf` (PDF), `mammoth` (DOCX), in-process BM25 |
| Images | `sharp` (WebP optimisation) |
| Export | `jszip`; Vercel REST API for deploy |
| Tests | Vitest 2, node environment, `src/**/*.test.ts` |
| Platform | Windows 11; agent shell commands run through **Git Bash** |

---

## 3. Run and verify

```bash
npm install
```
```bash
npx prisma db push
```
- Use `db push`, **never `migrate dev`**. `migration_lock.toml` says `postgresql` while the schema says `sqlite`, so `migrate dev` fails with P3019.
- `postinstall` runs `prisma generate`.

Everyday use - a production build of the web server plus the worker process (§7.19):
```bash
npm run pixe
```
- `scripts/start-pixe.mjs` builds when the code is newer than `.next/BUILD_ID` (`-- --build` forces it), then runs `next start -H 127.0.0.1 -p 3001` with `PIXE_WORKER=external` and the worker (`npm run worker`), restarting either if it exits.
- `start-pixe.bat` starts `ollama serve` if it is installed and not running, then `npm run pixe`, waits for the server to answer, and opens the browser.

Working on Pixe itself:
```bash
npm run dev -- -p 3001
```
- With no separate worker, one starts inside the dev server (`src/instrumentation.ts`); it steps aside while `npm run worker` is running.
- `.claude/launch.json` has `pixe` (dev, port 3001) and `pixe-prod` (the launcher).
- Ollama (localhost:11434) is the only external service, and only for local models.
- Health at a glance: `/status` (linked from Settings).

Local models must be built from the Modelfiles in `ollama/` (they set `num_ctx 8192`; see trap T8):
```bash
ollama create pixe-qwen3:4b -f ollama/pixe-qwen3-4b.Modelfile
```

Verify a change:
```bash
npx tsc --noEmit -p tsconfig.json
```
```bash
npx vitest run src/lib/taste src/lib/visual-critique src/lib/component-memory.test.ts src/lib/deploy.test.ts src/lib/model.test.ts src/lib/model-capabilities.test.ts src/lib/project-archive.test.ts src/lib/routes.test.ts src/lib/spec-detect.test.ts
```
Do not run a bare `npm test`. It also picks up `src/lib/_build.test.ts`, which starts a **real** website build (§13).

---

## 4. Architecture at a glance

```
Browser (Next.js pages, TanStack Query polling)
   │  tRPC: messages.create / projects.create / projects.resume
   ▼
src/modules/*/server/procedures.ts  ── stores the USER message, refuses if a run is active,
   │                                   then fires `void runProjectTask(...)` (not awaited)
   ▼
src/agent/index.ts  runProjectTask
   ├─ installProviderThrottle()      wraps global fetch: pacing, 429 retry, param repair
   ├─ clearProgress / clearCancel / markRunActive
   ├─ dispatch by Project.mode ──► runChatTask | runWebsiteTask | runAgentTask(repo)
   ├─ API-key failover loop: a 401/402/403/429 rests the key and retries on the next (≤ #keys)
   └─ finally markRunFinished
         │
         ▼  each runner writes as it goes:
   ActivityEvent rows (feed) · Project.liveFiles / liveProgress / liveSandboxUrl
   and finally a Message (RESULT | ERROR | CANCELLED), with a Fragment on success
         ▲
Browser polls projects.activity / projects.liveFiles / messages.getMany / projects.critiqueRounds
```

---

## 5. Repository map

```
D:\pixe
├── CONTEXT.md                 this file
├── docs/                      PIXE-CONTEXT.md (older operational doc), PIXE-RESEARCH-CONTEXT.md
│                              (paper framing), taste-engine.md (Taste Engine design + how-tos)
├── .env                       defaults (DB path, model ids, flags). Settings row overrides model config
├── prisma/schema.prisma       9 models, SQLite; dev.db holds API keys, never commit it
├── ollama/*.Modelfile         pixe-qwen3-4b, pixe-llama3.1-8b (num_ctx 8192)
├── start-pixe.bat             Ollama + dev server launcher
├── vitest.config.mts          short-circuits PostCSS discovery, do not remove
├── sandbox-templates/nextjs   E2B template source
├── .local-sandbox/            (gitignored) template/, projects/<slug>/, ports.json
├── .workspaces/<projectId>/   (gitignored) repo-mode clones
├── .uploads/  .critiques/     (gitignored) runtime images / critique screenshots
└── src/
    ├── agent/                 pipelines
    │   ├── index.ts                 START HERE: dispatch + key failover (131 lines)
    │   ├── run-website-task.ts      website network, verification, finish (1,651)
    │   ├── run-task.ts              repo network, commit/push (1,265)
    │   ├── run-chat-task.ts         chat + document retrieval (195)
    │   ├── taste-agent.ts           Design Direction + optional 1-shot LLM refinement (261)
    │   ├── taste-prompt.ts          composes each website agent's system prompt (110)
    │   ├── taste-tools.ts           critiqueDesign tool
    │   ├── visual-critique-loop.ts  screenshot → critique → refine → verify (209)
    │   ├── asset-scout.ts           real photos into public/assets (128)
    │   ├── component-source.ts      21st.dev (3 wrapped tools) + Componentry (313)
    │   └── component-memory-tools.ts findSavedComponent (only if memory non-empty)
    ├── inngest/               execution substrate (name is historical)
    │   ├── sandbox.ts               local/E2B sandbox, ports, dev servers, self-healing (858)
    │   ├── repo-workspace.ts        clone, diff, checks, integration checks, push (857)
    │   └── utils.ts                 getSandbox(), lastAssistantTextMessageContent()
    ├── lib/                   mostly pure logic, most of it tested
    │   ├── taste/                   Taste Engine, 10 modules, 1,705 lines
    │   ├── visual-critique/         screenshot.ts (Playwright), vision-client.ts (raw fetch)
    │   ├── providers.ts  model.ts  model-capabilities.ts  key-pool.ts  provider-throttle.ts
    │   ├── run-context.ts           live state, progress, cancel, run-active, AsyncLocalStorage
    │   ├── conversation.ts          message ordering fix (read its comment)
    │   ├── tool-schema.ts           toolParams(): forbids .optional()
    │   ├── file-content.ts          write-time guards, globals.css import repair
    │   ├── browser.ts               launchBrowser (Chromium→Edge→Chrome), findRuntimeErrors
    │   ├── spec-detect.ts           "is this prompt a spec?" + spec coverage
    │   ├── documents.ts             extraction, chunking, BM25 (578)
    │   ├── component-memory.ts  critique-store.ts  project-archive.ts  deploy.ts  routes.ts
    │   ├── attachment-assets.ts  net-guard.ts (SSRF)  limits.ts (MAX_PROMPT_CHARS=60,000)
    │   └── db.ts                    Prisma singleton
    ├── modules/<feature>/     server/procedures.ts (tRPC) + ui/
    │                          attachments, components, home, messages, projects, settings, taste
    ├── app/                   pages + API routes (§9)
    ├── prompt.ts              repo-mode prompts + TITLE/RESPONSE
    ├── prompt-website.ts      website prompts (build, compact, spec, plan, scaffold, QA, design, taste)
    ├── prompt-chat.ts         CHAT_PROMPT, DOCUMENT_PROMPT
    ├── trpc/                  init (protectedProcedure), routers/_app.ts, client/server helpers
    ├── generated/             Prisma client: DO NOT EDIT
    └── middleware.ts          Clerk; "/", sign-in/up and **/api(.*)** are public
```

---

## 6. The three modes

### 6.1 Chat (`run-chat-task.ts`)
- A single `chat-agent`: no tools, no sandbox.
- History is taken newest-first under a **48,000-character budget**, up to 40 earlier messages. ERROR and CANCELLED messages are excluded.
- **Thinking is switched off here, and only here** (`makeModel`): 2,048 tokens, temperature 0.7. With thinking on, "hello" took 2m15s on qwen3:4b.
- If the project has documents, `selectPassages()` picks passages and appends `DOCUMENT_PROMPT` plus the passages to the system prompt (§7.6).
- The conversation is passed via `conversationMessages(history, newMessage)` and `run(CONVERSATION_INPUT, { state })` (trap T4).

### 6.2 Website (`run-website-task.ts`)

**Order of operations**
1. Resolve the provider config. The API key is read outside any "step", so it is never serialised.
2. Pick the prompt size. The long `WEBSITE_BUILD_PROMPT` (~3.3k tokens) is replaced by `..._COMPACT` (~360 tokens) when the provider is local **or** `AGENT_MAX_TOKENS ≤ 4096`.
3. **Spec detection** (§7.5), on the current message *or* the project's first message. Spec mode turns off the taste brief, scaffold, design pass, critique, component tools and harvest.
4. Attach component tools: 21st.dev and Componentry (§7.3), and component memory if it is non-empty.
5. Create the sandbox and **record `liveSandboxUrl` immediately**, so the preview shows the build in progress. The dev server is **started, not awaited** (`createSandbox`); anything that talks to it first calls `whenServerReady(projectId)` (the verification target, the agents' `terminal` tool, manual verification). `ensureServer` allows one start per project at a time.
6. Load the previous 5 messages.
7. **Carry previous files:** write `liveFiles` back into the sandbox, because creating a sandbox resets `app/` to the template.
8. `isFollowUp` = a Fragment exists **and** files were carried over. A follow-up skips plan, scaffold and design (unless the taste changed) and is told to make the smallest change.
9. Stage attachments: copy `.uploads/*` into the sandbox's `public/uploads/` and rewrite the URLs in the prompt and history.
10. **Taste:** resolve or reuse the Design Direction (cached on `Project.designDirection`, keyed by `designDirectionHash`). The asset scout (fresh build or taste change) is **started here but not awaited**: it downloads while the backend is generated and the planner runs. The router awaits it (`applyScoutedAssets`) before the first agent after the planner, and swaps `state.data.assetNote` from the picsum fallback to the real photos.
11. Build the initial conversation: history, then a sandbox/asset note, then **the request last**.
12. Run the network (router below), within the `AGENT_MAX_ITER` turn budget.
13. On a provider error, save a readable ERROR message and return `{ok:false,status}`. `index.ts` may then retry with the next key.
14. If stopped, save a CANCELLED message. The files stay in place.
15. Title and reply generators (utility model, 1,024 tokens each), **in parallel**. If either fails, a fallback text is used.
16. Sync the data layer for a full-stack app, then the **quick gate**: one `quick` verification of what is on disk now (the design pass can write after the agents' last `verifyApp`).
17. **Quick gate passed:** save the RESULT Message and Fragment at once, with a note that the full checks are running. Then, via `runInBackground` (§7.9): the Visual Critique Loop (§7.2), the full quality pipeline (§7.12), updating the message's verification note and the Fragment's files, and harvesting components (§7.3) if it passed. Download and deploy stay gated on that result (§7.17).
18. **Quick gate failed** (or no `<task_summary>`): the critique is skipped and the full pipeline with repair runs in the foreground, as before; `isError` = no `<task_summary>` **or** 0 files **or** the final check failed.
19. Measured without a model (`src/e2e/timing.e2e.test.ts`, the generated customer manager): the full suite took 328-742 s across three runs, the quick gate 40-50 s. That difference is what a user no longer waits for.

**Router**, around `run-website-task.ts:1316`:
```ts
if (isCancelled(projectId)) return;
if (ENABLE_PLAN_PASS && !specMode && !isFollowUp && !data.plan && planTries < 2) return planningAgent;
if (!specMode && !isFollowUp && !data.scaffoldDone && scaffoldTries < 3)        return scaffoldAgent;
if (!data.codingDone)                                                           return codeAgent;
if (data.buildPassed !== true) return qaTries < 6 ? qaAgent : codeAgent;
if (ENABLE_DESIGN_PASS && !specMode && (!isFollowUp || tasteChanged) && !data.designDone) return designAgent;
return; // done
```

**Agents**

| Agent | Model role / temp | Tools | Done when |
|---|---|---|---|
| `planning-agent` | reasoning / 0.3 | terminal, readFile (kept so reused tool calls don't 400) | any text, which sets `plan` |
| `scaffold-agent` | coding / 0.2 | createOrUpdateFiles, readFile, component tools | `<scaffold_ready>` |
| `code-agent` | coding / 0.1 | terminal, createOrUpdateFiles, readFile, verifyApp, component tools | `<task_summary>` |
| `qa-agent` | coding / 0.1 | terminal, createOrUpdateFiles, readFile, verifyApp | `buildPassed` (prints `<checks_passed>`) |
| `design-agent` | reasoning / 0.6 | above + `critiqueDesign` + component tools | `<design_approved>` |

Four more LLM roles run outside the network and cost no network turns: the taste refinement (one-shot, 30 s timeout), `visual-refinement-agent`, `fragment-title-generator` and `response-generator`.

**Tools**
- `createOrUpdateFiles({path, content})` writes **one file per call**. Batched files broke JSON serialisation.
  - It rejects uncompilable content (`checkFileContent`) and re-adds `import "./globals.css"` to the root layout.
  - It records the file to `liveFiles` and reports **missing local imports**, giving the exact path to create.
- `readFile({files: string[]})`, `terminal({command})`, and `verifyApp({})`.

**`runVerification()`**: one function, used by both `verifyApp` and the final gate.
1. `npx tsc --noEmit`, output truncated to 6,000 characters.
2. Find routes with `find app -name page.tsx`, skipping dynamic segments, then `curl` each one. Anything other than 200 counts as broken.
3. The root layout must still import `./globals.css`.
4. `app/page.tsx` must exist and must not be the starter page (it must not contain "Get started by editing").
5. If 1–4 pass:
   - In spec mode, run **spec coverage**.
   - Run a **real-browser runtime check**: `findRuntimeErrors`, waiting 2.5 s after load (6 s in spec mode). Thrown page errors fail the check. Console errors are only reported.
6. On route failures, the tail of the dev-server log is appended, because that is where the actual compile error is.
7. The tool also appends the file inventory. With fewer than 3 files it tells the agent to split the UI into components.

### 6.3 Repo (`run-task.ts` + `inngest/repo-workspace.ts`)
- **Workspace setup:**
  - It needs `Project.repoUrl`.
  - Clone with `git clone --depth 50` into `.workspaces/<projectId>/`.
  - The working branch is `pixe/<first 8 chars of projectId>`, cut from `baseBranch` (default `main`).
  - The clone **persists across messages**, so each follow-up builds on the last change.
- **Baseline:** before editing, the repo's own checks are run and stored in `pixe-baseline.json`, so failures that were already there are not blamed on the change.
- **Check commands it detects:** `npm test` (unless the script is "no test specified"), `npm run lint`, `npm run typecheck`; `npm run build` if there are none of those; `pytest -q` if Python markers exist.
- **Tools:** `listFiles`, `searchRepo`, `readFiles`, `editFile`, `writeFile`, `runCommand`, `runChecks`, `verifyIntegration`.
- **Agents and router:**
  - `explore-agent` → `<findings>` (2 tries).
  - `plan-agent` → `<plan>` (2 tries). After its tries, a phase accepts raw output longer than 40 characters.
  - `edit-agent` → `<task_summary>` (14 tries). It is also re-selected while checks fail, or while nothing has changed yet (no edit and no git op).
  - `integration-agent` runs until the `verifyIntegration` tool passes (8 tries). Its `<integration_approved>` tag is advisory only.
  - The turn budget is `AGENT_MAX_ITER`.
- **`runIntegrationChecks`** answers "can this branch actually be merged?":
  1. Half-finished operations (`MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`).
  2. Unmerged index entries.
  3. Conflict markers in text files.
  4. `git merge-tree --write-tree --name-only <ours> FETCH_HEAD` (exit 1 means conflicts).
  5. The repo's checks, compared against the baseline.
  - `mergeUntested` is reported honestly when the base branch can't be fetched.
- **Finish:**
  1. Collect the diff and changed files, then re-run the integration check server-side.
  2. Commit **only on success**.
  3. Push every branch the run is responsible for: the checked-out branch if it is committed or ahead of base, plus any branches created with `git branch x`.
  4. Pushes use `GIT_ASKPASS`, so the token never appears in argv or `.git/config`. Nothing is pushed to the base branch, and nothing is force-pushed.
  5. The reply includes a compare URL.
- A command failing with **"already exists"** counts as satisfied (trap T10).

---

## 7. Subsystems

### 7.1 Taste Engine (`src/lib/taste/`, `src/agent/taste-agent.ts`, `docs/taste-engine.md`)
```
TasteInput (styleKeys, blend, 4 sliders 0–100, free text, industry, audience)
  → resolveDesignDirection()   pure, total, cannot fail          (resolve.ts)
  → buildDesignSystem()        type scale, spacing, radius, …     (design-system.ts)
  → composeDesignBrief()       ≤ 3,200 chars of prompt text       (prompt-compose.ts)
```
- **7 styles:** `cinematic` (the default), `editorial`, `swiss`, `brutalist`, `luxury`, `organic`, `futuristic`.
- **Anti-patterns:** 9 `GLOBAL_ANTI_PATTERNS`, combined with each style's `avoid` list.
- **7 cliché detectors** (`anti-cliche.ts`): `GRADIENT_PURPLE`, `EXCESSIVE_ROUNDED`, `REPEATED_THREE_COL_GRID`, `CENTERED_EVERYTHING`, `PLACEHOLDER_COPY`, `WEAK_HERO_HIERARCHY`, `SHADOW_EVERYWHERE`.
- **No style picker in the UI.** A one-shot LLM call (`TASTE_PROMPT`, 30 s timeout) chooses the style keys from the prompt and refines colour, type and imagery. It also writes an **asset plan** with search queries. On any failure it falls back to the deterministic default.
  - Explicit `styleKeys`/`blend` in `Project.tasteInput` are respected, but only the tRPC `projects.updateTaste` sets them. No UI calls it.
- **`signatureComponents` + `motionSpec`** come from the **dominant style only**. They are the fields that change what gets built: named, buildable patterns rather than descriptions of a feeling.
- **Inject, don't offer:**
  - 7 of the 8 retrieval functions (`retrieval.ts`) are injected into prompts.
  - Only `critique_design` is a tool (`critiqueDesign`, on `design-agent`).
  - Component sources and memory are tools because they depend on the query.

### 7.2 Visual Critique Loop (`src/agent/visual-critique-loop.ts`)
1. **Pick a vision model** (`resolveVisionModelDetailed`, `model-capabilities.ts`), in this order:
   1. An explicit `visionModel` (Settings, or env when the providers match).
   2. The provider catalogue: OpenRouter `/models` → `input_modalities`, cached for 30 min.
   3. A name regex.
   - If none is found, the loop is skipped and the activity log says why.
2. Take a Playwright screenshot at 1440×900. The browser is bundled Chromium, falling back to Edge, then Chrome.
3. Run the cliché detectors, then send the vision call (raw `fetch`, OpenAI-compatible or Anthropic). It must return strict JSON: `{verdict, issues:[{description, fix, severity}]}`.
   - Parsing is lenient: the verdict is derived from the issues when it isn't usable.
   - Timeout 120 s, 3,072 tokens, 2 attempts.
4. If the verdict is `ship` or there are no issues, it's approved.
5. Otherwise `visual-refinement-agent` (coding model, at most `VISUAL_REFINEMENT_MAX_ITER` iterations) applies up to 5 issues, then the build is re-verified.
6. Rounds: 0–3, default 2.
7. Every round is persisted to `CritiqueRound`, with the PNG saved in `.critiques/`. It is recorded **before** refinement, and its outcome is `approved | applied | reverted | failed`.
8. The UI shows rounds in a strip under the preview.
9. See §14 for an issue with the "reverted" path.

### 7.3 Component sources and component memory
- **Sources** (`component-source.ts`):
  - **21st.dev:** only 3 hand-wrapped read-only tools (`search21stComponents`, `get21stComponent`, `search21stLogo`), and only when `TWENTYFIRST_API_KEY` is set. Its full MCP server is deliberately **not** attached, because it exposes delete/edit tools on the key owner's account.
  - **Componentry:** a public shadcn registry (`searchComponentry`, `getComponentryComponent`), always on.
  - The prompt only mentions tools that are actually attached.
- **Memory** (`component-memory.ts`, `component-memory-tools.ts`):
  - **Harvest:** after a *verified*, non-spec build, collect `app/components/*.tsx` files that are 200–8,000 characters and have a capitalised export.
  - **Classification:** 12 kinds (hero, bento, spotlight, marquee, counter, faq, nav, footer, pricing, testimonial, cta, other), using **ordered** regex signals.
  - **Dedupe:** by SHA-1 per user (`@@unique([userId, sourceHash])`).
  - **Retrieval score:** kind +10, name +6, summary +2, source +1, +0.5 per reuse (up to 3), pinned +5. A score of 0 is never returned.
  - **`findSavedComponent`** is attached **only when the memory is non-empty**.
  - **Gallery** at `/components`: filter, view source, pin, delete.

### 7.4 Asset Scout (`src/agent/asset-scout.ts`, `src/lib/taste/asset-scout.ts`)
- Works per role in the taste asset plan, up to `MAX_SCOUTED_ASSETS` (6).
- Searches **Unsplash** if `UNSPLASH_ACCESS_KEY` is set (it isn't). Otherwise it uses **Openverse** (no key, prefers photographs, records the license).
- Images are run through `sharp`, saved as 1600 px wide WebP to `public/assets/<id>.webp`, and listed in `Fragment.assetManifest`. Attribution goes into the export README.
- Each image fails on its own without affecting the others. With no photos, the prompt falls back to `picsum` seed URLs.

### 7.5 Spec mode (`src/lib/spec-detect.ts`)
- A prompt counts as a spec when it is **≥ 1,500 characters and has ≥ 3 of 6 signals**:
  - written-out CSS rules (≥ 5)
  - `@keyframes`/`@media`/`@font-face`
  - ≥ 5 markup tags
  - media asset URLs or file names
  - "exact / do not substitute / acceptance criteria" wording
  - DOM/React API names (`querySelector`, `useEffect`, …)
- In spec mode the request is implemented literally: there is no brief, scaffold, design pass, critique, component substitution or harvest.
- Verification adds **spec coverage**: the asset URLs and file names, element `id`s and `@keyframes` names from the spec must appear in the written files.

### 7.6 Document retrieval (`src/lib/documents.ts`, `POST /api/documents`)
- **Upload and extraction:** files up to 25 MB, parsed with `unpdf` (PDF, per page), `mammoth` (DOCX), or as plain text. Stored in `Document.text` and `chunks` (JSON).
- **Chunking:** structure-aware, 1,100 characters with 180 overlap. It detects headings and table rows and splits at section boundaries.
- **Scoring:** BM25 with k1 = 1.5 and b = 0.75. Headings are indexed twice.
- **Context budget:** 12,000 characters.
- **`splitQuestions()`:** a message with several questions is retrieved per question.
- **`isOverviewQuestion()`:** strips meta words ("summarise", "topics") and checks whether any content words remain. If none do, it returns a spread across the whole document.
- **Spread fallback:** an attached document is **never** left unused, even when nothing matches lexically.

### 7.7 Sandbox (`src/inngest/sandbox.ts`)
- **Interface:** `PixeSandbox` = `{ sandboxId, internalPort, files{write, writeBinary, read}, commands.run, getHost, setTimeout }`. Agents write against `/home/user`, which the local provider remaps.
- **Local workspaces:**
  - The template lives in `.local-sandbox/template` (create-next-app + shadcn).
  - Each project gets its own workspace at `.local-sandbox/projects/<slug>/`, with `node_modules` junctioned to the template's.
- **Ports:**
  - Assigned from 3100 (up to +100) and persisted in `ports.json`, **keyed by slug**.
  - Ports must never move, because preview URLs are stored in the DB.
- **Live previews:**
  - `MAX_LIVE_PREVIEWS` (3) dev servers run at once, with LRU reaping.
  - A workspace is **never reaped mid-build**. The "is it building?" probe is injected via `setBuildActivityProbe`, which avoids a circular import.
- **Self-healing:**
  - `healStylesheetPackages` installs packages that `globals.css` imports, plus framer-motion, tailwind-merge, clsx and lucide-react.
  - `healSharedLib` restores `lib/utils.ts` (`cn()`).
  - `resetAppDir` overwrites files in place and never deletes a watched file (trap T2).
  - `ensureServer(pristine)` restarts a wedged server.
- **Reopening an old project:** `projects.restorePreview` → `ensurePreviewServer` / `restoreProjectFiles`.
- **E2B:** template `pixe-nextjs-test-912`, port 3000.

### 7.8 Providers, models, keys, throttle
- **Providers** (`providers.ts`): `ollama`, `openrouter`, `openai`, `foundry`, `anthropic` (native adapter) and `custom` (any OpenAI-compatible endpoint).
- **Roles:** `reasoning`, `coding`, `utility`, plus an optional `vision`.
- **Resolution order:** Settings row → env → provider defaults.
  - **Env model, base-URL and vision values are only used when the selected provider equals `MODEL_PROVIDER`.** Otherwise an Ollama id would be sent to OpenRouter.
- **`model.ts`:**
  - A comma-separated model list becomes OpenRouter's `models` fallback chain. Other providers use the first id.
  - "Thinking" families (qwen3, deepseek-r1, gpt-oss, magistral, nemotron) get at least 3,072 tokens.
  - Every call is capped at `AGENT_MAX_TOKENS`.
  - `max_completion_tokens` is used for `api.openai.com`, and temperature is omitted for OpenAI `o*`/`gpt-5`.
  - Thinking stays **on** for tool-calling agents: qwen3 with thinking off emits no tool calls.
- **Key pool** (`key-pool.ts`):
  - Keys can be separated by newlines or commas.
  - Cooldowns, held in memory: 429 → 10 min, 402 → 12 h, 401/403 → 24 h, anything else → 5 min.
  - Keys are logged by their last 4 characters only.
  - **Failover path, end to end** (2026-11-21): the throttle turns any non-OK response into an error carrying `status code: NNN` → agent-kit does not catch it → each runner's catch parses that status → `runProjectTask` rests the key and reruns on the next. agent-kit itself **never checks `res.ok`** (it just `.json()`s the body), so the throttle is the only thing that makes a 401/429 an error at all.
  - The pre-flight key check (`key-health.ts`) rests every key the provider refuses (401/403), so the loop never spends an attempt on a known-dead key. It never clears a cooldown: a daily-capped OpenRouter key still answers `/key` with 200.
  - **Cooldowns are shared across processes** for display (`key-cooldowns.ts`): the worker writes each start/end to `Usage` as `keyrest:<sha256 prefix>` (never the key), and Settings reads that view. Before this, Settings - served by the web server - always showed "0 resting" while the worker skipped spent keys. Picking a key still uses only the in-memory pool.
  - **Provider errors are typed** (`src/lib/provider-error.ts`): the throttle throws `ProviderError { status, kind }`, and every runner and the repair agent read the status with `statusOf(e)` - the field first, following `cause` chains, with the old `status code: NNN` text only as a last resort. Before, failover depended on the wording of an error string. `provider-error.test.ts` checks that agent-kit passes the very instance through unwrapped; if an upgrade starts wrapping errors, that test fails instead of failover quietly going back to depending on text.
  - **Malformed tool-call JSON is repaired** (`src/lib/tool-json.ts`, applied by the throttle to every successful OpenAI-format response): code fences, prose around the object, raw newlines and invalid escapes inside strings (backslashes are doubled, never dropped), trailing commas, double encoding, backtick strings. A call that cannot be repaired (a truncated one) is removed and replaced by a note the model reads next turn, instead of agent-kit throwing "Failed to parse JSON with backticks" and ending the run. Proven end to end in `tool-call-repair.test.ts` against the real agent-kit, including the control case without the repair.
  - Tested without real keys in `src/agent/key-failover.test.ts`: real `runProjectTask`, throttle, agent-kit and runner, with only `fetch` faked per key (spent, revoked, short rate limit, out of credit, all dead, pre-flight refusal, cooldown remembered across runs, localhost provider, cross-process view).
- **Throttle** (`provider-throttle.ts`):
  - Wraps global `fetch` for `/chat/completions`, `/v1/messages` and `/api/chat`. Local providers skip only the **pacing**; error handling applies everywhere. (Until 2026-11-21 local URLs skipped the whole wrapper, so a 401/429 from a localhost provider - a LiteLLM proxy, any custom endpoint - was parsed as a completion and failover never fired.)
  - Minimum spacing between calls is `PROVIDER_MIN_INTERVAL_MS`.
  - Retries 429 with backoff (up to 4 times, 60 s max), and can tell a short-window 429 from a daily cap.
  - **Shrinks `max_tokens`** when a 402 says "can only afford N".
  - Drops or renames a parameter the provider rejected, then retries.
  - Reports retries to the right project via AsyncLocalStorage (`withRunContext`).
- **Settings "Test" button:** makes a real completion **and** a real tool call, sampled several times, because small models only call tools intermittently.

### 7.9 Run state, progress, cancel, resume (`src/lib/run-context.ts`)
- **Live columns on `Project`:**
  - `liveFiles`: path → contents for the current run (the Files tab).
  - `liveProgress`: `{turn, max, startedAt}`.
  - `liveSandboxUrl`.
- **`ActivityEvent`:** an append-only feed, with consecutive duplicates collapsed. The client polls it. `liveFiles` is polled every 1.5 s and critique rounds every 3 s.
- **Cancel:** an in-memory `Set` on `globalThis`, checked by the router every turn and between key retries. It produces a `CANCELLED` message.
- **Run-active set:** `messages.create` and `projects.resume` refuse with CONFLICT while a run is active. After a server restart, this is also how stale `liveProgress` is detected.
- **Background work** (`runInBackground`): a website build's full checks after its result is shown. `isRunActive` stays true for it (restore, verify and resume are refused), but `messages.create` may take over: `claimFromBackground` stops it (between verification stages, critique rounds and repair attempts, via `VerifyOptions.isCancelled`), waits, and then starts the new run. The Stop button also stops it.
- **Resume:** sends the latest user message again. The runners pick up what is already on disk.

### 7.10 Export and deploy
- **Download:** `GET /api/projects/[id]/download` returns a zip built by `collectProjectFiles()`. That one code path is also used for deploy, and it gathers:
  - the template, the written files, and the whole `app/` tree
  - referenced public files
  - `package.json` plus `missingDependencies()`
  - a README with photo attribution
  - `.env*` files are excluded.
- **Deploy:** `projects.deploy` deploys to **Vercel only**.
  - Files are uploaded by SHA-1 to `/v2/files`, one after another on purpose, then `POST /v13/deployments`.
  - The token comes from Settings or `VERCEL_TOKEN`.

### 7.11 Attachments and connectors
- **Image uploads:**
  - `POST /api/uploads` accepts PNG, JPEG, WebP, GIF or SVG up to 8 MB and stores it as `.uploads/<uuid>.<ext>`.
  - `GET /api/uploads/[name]` checks the name against a strict regex and serves SVG with a restrictive CSP.
  - In website mode, `stageAttachments()` copies each one into the site.
- **Web-page connector:**
  - `POST /api/connectors/fetch` accepts only public http(s) URLs (`assertPublicUrl`, re-checked on each of up to 3 redirects).
  - Responses are capped at 2 MB, must be HTML or text, and are returned as at most 20,000 characters of text.
- **Speech-to-text:** the composer has a hook for it (`use-speech-to-text.ts`, browser SpeechRecognition).

---

### 7.12 Fix-and-verify engine (`src/lib/verification/`, `src/lib/repair/`, `src/agent/quality-pipeline.ts`)
- **Structured results.** Every check is a typed `CheckResult` (`id`, `category`, `status`, `severity`, `message`, `route`/`file`, `evidence`, `repairable`, `durationMs`, `skippedReason`).
  - Statuses: `passed` | `failed` (the app's fault) | `error` (the check could not run) | `skipped` (with a reason).
  - Severities: `blocking` | `warning` | `info`.
  - Report outcome: `failed` if a blocking check failed; `incomplete` if a blocking check could not run or was skipped; `verified_with_warnings`; `verified`. An empty run is never `verified`.
- **Modes** (`run.ts`):
  - `quick` is what the build agents' `verifyApp` calls: page invariants, `tsc`, local imports, app-spec consistency, server, every route, and a browser load of each route (runtime errors, console errors, failed requests).
  - `targeted` re-runs the failing checks plus that regression subset.
  - `full` adds dependency, config and env checks, links, a generic form smoke test, axe accessibility, a screenshot, an isolated `next build` (in `.local-sandbox/verify/`, never in the live workspace) and spec-derived acceptance tests. The build starts right after the type check and runs **alongside** the page, browser and acceptance checks. Whether that saves time is not yet shown: the build took 35 s in two timing runs and 273 s in a third, and the browser checks slowed under the contention.
- **Classification** (`classify.ts`) is deterministic: `tsc` lines, dev-server and build logs, and browser evidence become findings (`invalid-import`, `missing-dependency`, `runtime-exception`, `bundle-failure`, `missing-asset`, `broken-link`, `auth`, `database`, …). A model never decides what was observed.
- **Repair loop** (`engine.ts`, `policy.ts`):
  - Each attempt: snapshot → fix → targeted re-check → keep only if strictly better with nothing new broken (`compareChecks`) → otherwise roll back exactly the files the attempt touched.
  - "Nothing new broken" includes new type errors inside a type check that was already failing (compared by file and message, not line). `tsc` reports every error on every run, so a new one was introduced, not revealed. Before this, an e2e repair that fixed two routes and added TS2488/TS2693 was kept.
  - Rollback refuses on conflict: a file changed since the attempt, or a newer run took the workspace.
  - Order: deterministic fixes first (stylesheet import, undocumented env, undeclared installed package - never an install), then the repair agent (`src/agent/repair-agent.ts`) with the evidence verbatim.
  - The agent is also told what is there: for an unresolvable import, the engine lists the directory it reached into (`importLookupDirs`, `workspaceContext`) - "components/ui holds label.tsx" - and the instructions say paths are relative to the project. A small model given only "Cannot find module '@/components/ui/labels'" went looking under `/workspace`.
  - Stops on rules: verified, nothing actionable, attempts (`REPAIR_MAX_ATTEMPTS`, 3), two fruitless attempts in a row, timeout, cancel, conflict.
- **Persistence:** `QualityRun` (report JSON, versioned, evidence truncated) and `RepairAttempt` rows. The final state becomes a checkpoint, marked known-good when it passed.
- **Visual critique** is folded in as an `info` check (`visual-review`): it says whether it ran and why not, and never blocks. It now rolls back on disk, not only in memory.

### 7.13 Checkpoints and version history (`src/lib/checkpoints.ts`)
- Manifests (path → sha256) live in `Checkpoint` rows. Contents are immutable, content-addressed blobs in `.checkpoints/blobs/`, verified against their hash on read.
- `planRollback` touches only what an attempt wrote, and refuses if a file changed since. `planRestore` deletes only files Pixe wrote (live files plus repair-touched files); the user's own files are kept and reported. `app/layout.tsx`, `app/page.tsx` and `app/globals.css` are never deleted (T2).
- **Restore** (`quality.restore`):
  - Refuses while a run is active.
  - Checkpoints the current state first, so a restore is undoable.
  - Bumps `Project.generation`, which marks the last verification stale until it is re-run.
  - Re-syncs `liveFiles`, so the next run does not undo the restore.

### 7.14 App spec and backend builder (`src/lib/app-spec/`, `src/lib/fullstack/`, `src/agent/backend-builder.ts`)
- **The spec** (`schema.ts`, zod, versioned): entities and fields, operations, pages, auth (`none` | `local-credentials`), per-user ownership, integrations, env vars, acceptance criteria. It is stored on `Project.appSpec` and shown and edited in the Spec tab.
- **Where it comes from:**
  - `derive.ts` derives it deterministically from the request. It needs both a recognisable record (library: customers, tasks, contacts, products, notes, employees, or a generic "manage my X") and data intent. Landing pages and portfolios get no spec.
  - The planner may emit `<app_spec>` (prompt: `APP_SPEC_INSTRUCTIONS`). If it validates, it is merged; otherwise it is ignored.
  - After a build, `syncSpecWithCode` learns columns an agent added. The spec consistency checks (`spec:*`) catch an entity, API or page the code lost.
- **Generated before the agents run** (`codegen*.ts`), against the conventions in `conventions.ts`, which the acceptance tests share:
  - Prisma schema (`prisma-client` generator, output `lib/generated/prisma`, SQLite) and `lib/db.ts` (resolves a relative `file:` URL against `prisma/`).
  - zod validation and validated, owner-scoped API routes (`app/api/<plural>`, `[id]`).
  - List/new/detail pages with loading, empty, error and success states, labelled fields and `data-testid` rows.
  - When auth is required: scrypt passwords, an HMAC-signed session cookie (`SESSION_SECRET`), and a `middleware.ts` gate with server-side checks in every handler. `ADMIN_EMAILS` grants admin.
  - For REST integrations: one server-only `lib/integrations/http.ts`. It allows https only, refuses private/loopback/link-local addresses (loopback only with `INTEGRATIONS_ALLOW_LOCAL=true`, for mocks), re-checks redirects, and applies a timeout, a size cap, idempotent-only retries and secret redaction. Plus one route per spec operation (never a generic proxy) and `tests/mock-upstream.mjs`.
  - `.env.example`, `package.json` scripts (`postinstall: prisma generate`, `test: node --test tests/api.test.mjs` - a bare directory argument fails on Node 24) and `tests/api.test.mjs`.
- The preview gets its own `.env` (a random `SESSION_SECRET`); it is never exported.
- Prisma 6.19.0 was added to `.local-sandbox/template` (shared by every workspace through the junction).

### 7.15 Run records, interruption recovery, generations (`src/lib/run-records.ts`)
- `Run` rows hold kind, status, current stage and a bounded step history. `recordingSteps()` replaced the pass-through `step.run` stub in both runners.
- `recoverInterruptedRuns` is called on `projects.getOne` and `quality.latest`. It turns a `running` row no live process owns into `interrupted`, with an activity entry, a `CANCELLED` message (so Resume appears) and cleared `liveProgress`.
- `Project.generation` is bumped by every writer (website, repo, repair, restore). A rollback or restore records the generation it started under and refuses once a newer one exists.

### 7.16 Capability policy and local-only mode (`src/lib/model-policy.ts`)
- `assessModel`/`assessRole`/`assessForMode` ask the provider before a run:
  - Ollama `/api/show`: installed, `capabilities` (tools, vision), and `num_ctx`. Below 8,192 is refused, because of T8.
  - OpenRouter's catalogue: listed, `tools` in `supported_parameters`, image input, `context_length`.
  - Others are `assumed`.
- `runProjectTask` refuses a run with one message carrying the reason and remedy when the answer is definitive. Failures are not cached.
- `Settings.localOnly` refuses any non-local provider (a custom endpoint on localhost counts as local) and skips 21st.dev, Componentry, Openverse and Unsplash. It never switches provider.
- The Settings page shows a local-only switch and a per-role capability check.

### 7.17 Export gate and export check (`src/lib/export-gate.ts`, `src/lib/export-check.ts`)
- **Gate**, enforced in `GET /api/projects/[id]/download` (`?accept=`) and `projects.deploy` (`acknowledge`):
  - `verified` exports directly.
  - `verified_with_warnings` needs `warnings`.
  - `failed`, `incomplete`, never verified, or stale (generation moved on) needs `blocking`.
  - The archive carries `VERIFICATION.md`.
- **Archive:** ships `.env.example`, never `.env*`, `*.db`, `lib/generated/`, `dev-server.log` or `.pixe-built` (`NEVER_EXPORT`). The README has real setup steps for full-stack apps.
- **Export check** ("Check export" in the Checks tab):
  1. Writes the archive into `<os temp>/pixe-export-check/`, outside Pixe's tree (T22). A real install needs no junction, so T18 does not apply.
  2. Runs `npm install` from the registry, `.env` from `.env.example` (test-only secret), `npx prisma db push`, `npm run build` and `npm start` on a free port. Commands run in the platform's own shell (cmd.exe on Windows), as the person downloading it would, not Git Bash (T24). The server is stopped by its process tree and by its port.
  3. Tests every page, the app's own `npm test`, browser runtime checks and the acceptance tests against that server.
  4. Records it as a `QualityRun` with trigger `export`.

### 7.18 Product features added 2026-10-27
- **Dock of running jobs** (`src/components/job-dock.tsx`, mounted in the root layout; `jobs.dock`): cards bottom-right on every page for running projects (`runningProjects()` in run-context) and minimised ones (`src/lib/minimized-jobs.ts`, localStorage). Minimise is on the project page; opening a card returns to the tab it was minimised on.
- **Fast / Polished** (`Project.speed`): Fast skips the design pass, runs at most one critique round and passes no model repairer to the pipeline.
- **Request allowance** (`src/lib/request-quota.ts`, `settings.quota`): the throttle counts every hosted request in the `Usage` table (per host and UTC day, and per run). The composer shows requests left and `useQuotaGuard` warns before a run the day cannot finish. The limit is 50/day on OpenRouter's free tier and 1000 once credit was bought, read from `/key`, or "assumed" when that fails.
- **Plan before an app build** (`projects.planPreview`, `plan-dialog.tsx`): the derived spec is shown and editable. `finalizeEditedSpec` re-derives ownership, env and acceptance tests; "Just a website" stores a `static` spec.
- **Undo** on replies (`edits.undo`): every website run saves a `pre-run` checkpoint before writing; Undo restores the newest one older than the reply (`src/lib/restore.ts`, shared with History).
- **Editing the preview** (`src/lib/preview-inspector.ts` -> `instrumentation-client.ts` in each workspace, never exported; `preview-editor.tsx`; `edits.*`): Select sends a follow-up naming the element and its likely file (`locateElement`). Text and image edits write the source directly (`src/lib/source-edit.ts`), checkpoint first and re-verify in the background (`verifyInBackground`, which waits for the dev server to settle).
  - Text matching only counts whole text runs or strings. The same text in several places is decided by the clicked element's classes, then its landmarks (header/footer/nav). The same link twice in one file (desktop + mobile menu) is edited together. Anything else is refused rather than guessed.
- **Publish** (`publish.*`, `src/lib/github-publish.ts`): push to a GitHub repo through the Git Data API, then deploy links for Netlify, Cloudflare Pages and Vercel. Gated like the download.
- **Export lock**: `GateState.checking` (any run active, including background checks) refuses download, deploy and publish outright.

### 7.20 Added 2026-11-21
- **Taste editor** (`src/modules/taste/ui/taste-editor.tsx`, project menu → "Design style…", website projects): up to two styles with a blend, four dials, industry, audience and a note. Saves through `projects.updateTaste`; the next message re-runs design and visual review without replanning, so the dialog offers "Restyle now", which sends that message.
- **Preview while a server starts** (`preview-view.tsx`): a project opened after its dev server stopped used to show plain white for the whole cold start (measured 20 s and 65 s). It now shows "Starting the preview" with a real elapsed-seconds count, over the last verified home-page screenshot when one exists (`screenshot:/` check), and says so if starting fails. "Starting" is `restorePreview` pending with no live build - `live.progress`, not `live.sandboxUrl`, which outlives its run.
- **Share the preview** (`src/lib/share.ts`, `share` router, Share button in the preview toolbar): the network address of the running preview, and an opt-in public link through a Cloudflare quick tunnel (`cloudflared` on PATH or `PIXE_CLOUDFLARED`; never downloaded), behind a confirmation. Tunnels live in the web server process and end with it. Liveness is a TCP connect, not an HTTP GET - a dev server took 0.07-5.4 s to render the same page.
- **Pull requests from repo mode** (`src/lib/github-pr.ts`, `projects.openPullRequest`, button in the change view): only on request, defaulting to a draft when the repo's checks failed; an existing open PR for the branch is found rather than duplicated. `Fragment.pushedBranch` records what actually reached the remote. Older pushed changes have no `pushedBranch`, so they keep only the compare link in their message.
- **Local-model fallback** (`src/lib/local-fallback.ts`, `projects.localFallback`/`runLocally`, card under a failed message): offered only when no cloud key can be used and Ollama has a model that passes the real capability check. The button names the model and runs that one message; Settings are not changed. The override travels in the job payload and the run context (`ProviderOverride`), and every runner loads settings through `settingsForRun()` (`src/lib/run-settings.ts`) so it cannot reach part of a run and miss another.
- **Starter templates** (gallery → "New site from N pinned", `?starter=` on the home page, `Project.starterComponentIds`): a new site built around pinned saved components. Their source is pasted into the first build's prompt (bounded at 12,000 characters; the rest are named for `findSavedComponent`), ownership checked at creation and again when the source is read.
- **The GitHub token only goes to GitHub** (`src/lib/github-hosts.ts`): `github.com`, or hosts listed in `GITHUB_ENTERPRISE_HOSTS`. The push used to hand it to any https remote through `GIT_ASKPASS` - a GitLab repo received it on every push, and since `origin` is read at push time, an agent tricked into `git remote set-url` would have delivered it anywhere. `repo-push.test.ts` checks this with a real git repo.

### 7.21 Harness layer: traces, replay, evals, tool pipeline, context budget, lessons, questions (2026-11-21)
Built from a gap review against the harness-engineering literature (DeepSeek Harness's tool pipeline, repeat reminder, pruner and AGENTS.md loader were the closest models).
- **Every model call is traced** (`src/lib/call-trace.ts`): the throttle appends one JSON line per call to `.traces/<projectId>/<runId>.jsonl` - agent, model, message count, prompt size, tools offered, status, latency, attempts, usage, tool calls, repaired/dropped calls, and the full request and response bodies (`PIXE_TRACE_BODIES=off` drops them). Never a key: the URL is cut to host and path, headers are not recorded. 25 runs kept per project (`PIXE_TRACE_KEEP`). The asking agent comes from `noteAgent`, set by the harness at each turn. **Trace tab** on the project page (`harness.trace`, `src/modules/harness/ui/trace-panel.tsx`).
- **Replay** (`src/lib/replay.ts`): a trace's model calls are a cassette. Registered by host; the throttle answers every request to that host from it (metadata requests get an empty 200) and sends nothing. A request gets the earliest unused recording **with the same system-prompt key** (first 300 chars hashed), so parallel calls (title and reply) cannot swap; differences in tools offered, a recorded call to a tool no longer offered, an unmatched or exhausted tape are reported as `divergences`.
- **Eval set** (`src/evals/tasks.ts`, 8 website + 4 repo tasks; repo tasks carry their own fixture repository, cloned over `file://`) and **runner** (`src/evals/runner.ts`, `npm run eval`, `scripts/eval.mts`): live, record (keeps the trace as `evals/cassettes/<task>.jsonl`) or replay; scored on disk (routes, text, file count, Pixe's own verification outcome, commands run in the repo workspace, file unchanged). Uses its own DB (`.local-sandbox/evals/eval.db`), turns off questions, online extras (`PIXE_NO_EXTERNAL_SERVICES`) and lessons (`PIXE_LESSONS=off`) so runs are comparable. `--compare a.json b.json` diffs two result files.
- **Prompt ablation** (`src/lib/prompt-ablation.ts`): a prompt section is a heading line ending in `:`; `PIXE_PROMPT_ABLATE=id,id` removes those sections from every agent prompt (applied in the harness); `npm run eval -- --sections` lists them. Ablation needs **live** runs (a changed prompt makes the model answer differently; replay cannot measure it).
- **The harness** (`src/agent/harness.ts`): each runner passes every agent through `harnessAgent` (and `runAgentToCompletion` does for repair/refinement). It uses agent-kit's `onStart` (may replace prompt and history) and the agent's tool `Map`:
  - **Tool pipeline** (`src/agent/tool-pipeline.ts`): every tool call is timed and traced; a string result over 12,000 chars (6,000 for windows ≤16k) keeps 8,000 head + 2,000 tail with a note, the full text is kept in memory for **`readToolOutput({id, offset, length})`**, added to any agent that has a reading tool; identical consecutive calls (same agent, canonical args) get a reminder at 3 (gentle), 5 and 8 (detailed), advisory only, and an activity entry.
  - **History budget** (`src/agent/history-budget.ts`): no model call. Budget = 80% of the window - min(max_tokens, 25% of window) - system prompt. Cuts older tool results, then older assistant text, then drops oldest non-user turns (a call with its results), then as a last resort cuts recent results; never drops a user message; a note tells the agent. The window comes from the capability check (`noteContextWindow`, smallest role window), else `PIXE_DEFAULT_CONTEXT` (32,768).
- **Unknown tools no longer end a run**: `repairToolCallsInCompletion(body, offered)` drops a call to a tool the request did not offer, with a note listing the ones it did. That allowed **per-phase tool trimming**: website planner `[readFile, askUser]` (no terminal), scaffold and design lose component search, small models (compact prompt) lose component search entirely; repo planner `[searchRepo, readFiles, askUser]`.
- **Batched writes**: `createOrUpdateFiles({ files: [{path, content}] })`, up to 6 per call; each file is content-checked and **syntax-checked** (`src/lib/syntax-check.ts`, TypeScript parser loaded at run time with `createRequire`, never bundled); a failing file is refused with its line, the rest are written; missing imports are computed after the whole batch. The old `{path, content}` shape is still accepted. Prompts updated.
- **Repo instructions** (`src/lib/repo-instructions.ts`): AGENTS.md, CLAUDE.md, .github/copilot-instructions.md and the first 2,000 chars of CONTRIBUTING.md, 6,000 chars in all, re-read every turn (mtime cache), framed as repository content that cannot override Pixe's rules or ask to push/reveal tokens.
- **Lessons** (`src/lib/lessons.ts`, `Lesson` table, Settings → Lessons card): written only by code from a run's trace with fixed sentences (`malformed-tool-calls`, `unknown-tool:<name>`, `repeat-loop:<tool>`, `context-pressure`; tool names must match `^[A-Za-z][A-Za-z0-9_]{0,40}$`) or by the user. No tool lets a model write one (memory poisoning). Recorded in `runProjectTask`'s `finally` for website and repo runs; up to 1,200 chars injected into every agent's system prompt, user lessons first.
- **Questions** (`src/agent/ask-user-tool.ts`, `src/lib/question-format.ts`): only the planners have `askUser` (not in fast or spec mode, not when `PIXE_ALLOW_QUESTIONS=false`). One per run; the router stops, the runner saves a `QUESTION` message ("Options:" numbered list), and the project page shows the options as buttons that send the answer as the next message. Repo mode saves the findings in `Project.pausedState`, which the next run consumes so it does not explore again. The dock says "Needs your answer".
- **Tested**: `tool-pipeline.test.ts`, `history-budget.test.ts`, `website-tools.test.ts`, `src/lib/harness-pieces.test.ts` (ablation, unknown tools, syntax check, repo instructions, lessons, questions, replay matching) and `src/evals/eval-replay.e2e.test.ts` (e2e suite, 3-13 min depending on load) - the real `runProjectTask` in repo mode on a fixture repository with a scripted fake model: record and score an eval task, replay it with `fetch` throwing (same score, 0 requests, 0 divergences), the question round trip, and a repeat loop leaving a lesson the next run's planner receives.
- **Not yet seen with a real model**: none of this has run against a live provider here; the website half (batched writes, history budget on a real build, the Trace tab with a real run) is covered by unit tests only. No eval baseline exists yet - recording one costs real requests.

### 7.22 Borrowed from Strands harness-sdk (2026-11-22)
- **Phase-scoped history** (`src/agent/phase-history.ts`, applied in the harness's `onStart`): agent-kit hands every agent the whole network history. Now an agent gets the initial messages, its own turns (and its group's) in full, and other agents' **text only** - their tool calls and results are left out, always together. Groups: website `[code-agent, qa-agent]`; repo none. Network state is untouched. `PIXE_PHASE_SCOPE=off` restores the old behaviour (for evals). Strands' `subagent` (fresh context, final report only) is the model.
- **Outputs kept on disk** (`ToolPipeline.spill`, `spillDir`): cut tool results go to `.traces/<project>/<run>.spill/out-<sha1 12>.txt` as well as memory. Ids are content hashes - the same text is kept once and ids never collide between pipelines. `readToolOutput` looks in memory, then this run, then every earlier run of the project (a resumed run). The **history budget archives** what it cuts or drops (`budgetHistory({ archive })`), and its notes give the `readToolOutput` call. Malformed ids never reach the disk.
- **Checklist** (`src/agent/checklist.ts`): `updateChecklist({ items: [{ task, status }] })` (pending / in_progress / done / skipped, max 15, replaces the whole list) for the website planner + coder and the repo planner + editor. The current list is in their system prompt every turn; the planner is asked to write one; the activity feed shows "N of M done". A finish (`<task_summary>`) with open items goes back to the coder / editor with them named, at most **2** times (`CHECKLIST_NUDGES`). `PIXE_CHECKLIST=off` disables it.
- **Skills** (`src/agent/skills.ts`, `src/skills/<name>/SKILL.md`): shipped with Pixe only (never a repository's - untrusted). Frontmatter: `name`, `description`, `agents`, `triggers` (`tool` + `args` and/or `result` regex), parsed strictly (a malformed file is skipped with a warning). Agents get one line per skill and `loadSkill({ name })`; a **trigger** attaches the skill to the result of the call that shows it applies (an `npm install`, a verifyApp report naming `components/ui`), once per skill per agent. Two skills so far: `react19-packages` and `shadcn-components`; their text left `WEBSITE_BUILD_PROMPT` (replaced by one pointer line each). `PIXE_SKILLS=off` disables them; `PIXE_SKILLS_DIR` overrides the folder.
- The pipeline now has **after-hooks** (`PipelineOptions.after`) that may append text to a result - skills use it.
- **Tested** in `src/agent/harness-features.test.ts` (scoping, harness `onStart`, disk spill read by a later run, budget archive, checklist tool/prompt/bound, skills load/trigger/tool/parser, prompt text moved). Whether each one helps is an eval question: compare with `PIXE_PHASE_SCOPE=off`, `PIXE_CHECKLIST=off`, `PIXE_SKILLS=off` once a baseline is recorded.

### 7.23 Chat teams, voice, Team view (2026-11-22)
- **Chat has four paths** (`src/agent/run-chat-task.ts`). The composer's picker (Auto / Answer / Research / Analyze data / Write a doc) sends `intent` with the message (`messages.create` -> job payload -> `runProjectTask` -> runner). On Auto, rules in code choose (`src/lib/chat-intent.ts`): a data file uploaded since the last reply, or data words with data present -> data; a deliverable request ("write a brief/report/FAQ...") with documents -> docs; research wording -> research; else the old single call. The choice is traced as `gate: router chose <x>`. No model decides it.
- **Data** (`src/agent/chat/data-analyst.ts`, `sandbox.ts`, `sandbox-helpers.ts`, `src/lib/data-files.ts`): CSV / TSV / JSON / XLSX uploads in chat are kept whole under `.chat-data/<project>/data/` (XLSX read with jszip, each sheet a CSV; a JSON array of objects becomes a table) and described as a `Document` of kind `data`. The `data-analyst` agent has `describeData`, `runCode`, `finishAnalysis`. Code runs in **a separate Node process**: `--permission`, read only the project's data folder, write only the run's `out/`, no child processes or workers, a `--require` preload that makes every network API throw (Node 24's permission model does not cover the network), an env with only the two folder paths, 30 s timeout (`PIXE_SANDBOX_TIMEOUT_MS`), output capped. The helper library `pixe-data.cjs` loads CSVs with numbers parsed, has the usual statistics, draws charts as SVG **in code** (bar/line/pie/scatter), and `result()` reports figures. **The check**: the report must write every figure as `{{key}}`; `finishAnalysis` re-runs the final script from a clean folder and fills the placeholders from that run's `result()`; a hand-written number (other than years and small counts) or an unknown key sends it back (3 tries). The reply carries `[[chart:...]]` and `[[file:...]]` markers.
- **Research** (`src/agent/chat/research.ts`): `query-planner` (1 request) -> keyless search: Wikipedia API and arXiv API, plus `SEARXNG_URL` if set -> reader (BM25 passages per source, 12k chars) -> `research-writer` (every factual sentence ends `[S#]`) -> **claim check** in code -> `fact-reviser` only if needed (1 request) -> sentences still unsupported marked `*(unverified)*`. Off in local-only mode and with `PIXE_NO_EXTERNAL_SERVICES`. Page fetching is shared with the link connector: `src/lib/web-read.ts` (public addresses only, every redirect re-checked, size and time caps).
- **Docs** (`src/agent/chat/docs-writer.ts`): `outline-agent` -> passages per section from the uploads -> `doc-writer` (`[D#]`) -> claim check -> reviser if needed. Saved as `runs/<key>/document.md` with references, linked in the reply.
- **Claim check** (`src/lib/claim-check.ts`): per cited sentence, at least 60% of its content words in the cited text and every number present. Lexical: a floor, not a judge - it says so in every footer ("Checked: N of M cited sentences were found in the source they cite").
- **Serving and rendering**: `/api/chat-files/<project>/<run>/[out/]<file>.(svg|cjs|md|csv)` - owner only, exact path shape, SVG under a CSP that runs nothing, the rest as downloads. `rich-reply.tsx` renders charts, file links, citation superscripts, `(unverified)` in amber, headings, rules and links; plain replies are unchanged.
- **Voice** (`voice.tsx`, `src/lib/speakable.ts`): browser speechSynthesis + the existing SpeechRecognition hook (now exposes `start`/`stop`), no server, no key. Read each new reply aloud (toggle in the composer, remembered per browser), a Read button on every reply, and **hands-free**: the mic stays on, 1.8 s of silence sends, listening resumes after the reply is read. Works in every mode. Markers, links and the Sources/Checked footer are not read.
- **Team view** (`src/lib/team-roster.ts`, `src/lib/team-status.ts`, `harness.team`, `src/modules/harness/ui/team-panel.tsx`): a **Team** tab (and Team/Trace buttons that open a side pane in chat) showing every agent and every code step of the mode, in order, with the chat branches the router did not pick dimmed. From the run's trace: state (working - pulsing / done / passed / warning / failed / did not run), requests, tokens, time, tools used, repeats, history trims, errors; code steps show their last verdict. A handoff timeline (who worked when, click to select), "Worth knowing" insights (who took most of the time, most requests, repeated calls, trims, failing tools, failed checks, provider errors), and a detail panel per member (model, tools offered vs used, last reply or verdict, recent tool calls, decisions). Polls every 3 s while running. Website quick/full checks come from the reply and the latest `QualityRun`; repo's merge check from the fragment.
- **Agents added**: `data-analyst`, `query-planner`, `research-writer`, `outline-agent`, `doc-writer`, `fact-reviser`; code steps: router, search, reader, claim check, re-run check, sandbox.
- **Tested**: `src/agent/chat/chat-pieces.test.ts` (router rules, claim check, placeholders, CSV/XLSX/JSON, the real sandbox incl. denied file read outside, denied child process, denied write to the data, no DATABASE_URL, blocked network, timeout; arXiv parsing; reader; Team status; speech text) and `chat-teams-run.test.ts` (real `runProjectTask` with a scripted model and a fake Wikipedia: data with a refused hand-written figure then a checked reply and chart; research with a revised unsupported sentence and sources; docs with references and the saved file; a plain message still one call). Seen in the browser with a temporary project (since removed): chart, citations, unverified marks, footers, composer toggles, Team pane, detail panel, timeline; no console errors.
- **Not seen with a real model** (the OpenRouter key is expired). Voice was checked for rendering only - speech needs a real microphone and Chrome/Edge.

### 7.19 Worker, job queue, sign-in, key checks, status (2026-10-28)
- **Job queue** (`src/lib/jobs.ts`, `Job` and `WorkerHeartbeat` tables): the web server enqueues and reads; nothing in `src/modules` or `src/app` runs a runner directly. Kinds: `project-task`, `quality`, `verify-after-edit`, `edit-text`, `edit-image`, `undo`, `restore`, `restore-preview`. Edits, undo and restores are requests the web server waits on (`runJob` -> `awaitJob`); their logic is in `src/lib/edit-ops.ts`.
- **"Is this project busy"** is `projectActivity`/`isProjectBusy` (a queued, running or background job), not the in-memory `isRunActive`, which only means anything inside the worker. A `background` job (full checks after a shown result, the re-check after an edit) is claimable: a new message, Continue or an edit sets `stopRequested` and queues behind it (`takeProjectFor`); a running build refuses with CONFLICT.
- **Worker** (`src/worker/consumer.ts`, entry `src/worker/index.ts`): claims the oldest queued job of a free project, at most `PIXE_MAX_JOBS` (3) at once; relays `stopRequested` to the runners' cancel flag within a second; heartbeats every 5 s; recovers jobs of a dead worker (stale > 20 s): builds and checks are re-queued once (`attempts` < 2), an interrupted background check becomes a fresh `verify-after-edit`, waited-on requests fail, and stray `Run`/`QualityRun` rows are closed. Measured: killing the web server mid-verification left it running to "verified"; killing the worker mid-verification had the restarted worker finish it on attempt 2. Inline mode (`npm run dev` alone) uses the same queue and yields to a separate worker.
- **SQLite runs in WAL mode** (set once on `prisma/dev.db`; `*.db-wal`/`*.db-shm` are git-ignored), since two processes now write.
- **Local single-user sign-in** (`NEXT_PUBLIC_PIXE_AUTH=local`, `PIXE_LOCAL_USER_ID`; `src/lib/auth.ts`, `src/lib/auth-client.tsx`): no Clerk at all, every request is the owner. The middleware answers only localhost hosts, and `next start` binds 127.0.0.1. Clerk mode is unchanged when the variable is absent. Removes T26 and lets automated browser tests in; it also fixed the production build's `/_not-found` prerender failure without Clerk keys.
- **Key checks** (`src/lib/key-health.ts`): one metadata request per key (OpenRouter `/key`, Anthropic `/v1/models`, others `/models`, Ollama `/api/tags`), cached 5 min. Run on save (Settings shows the result), polled by the warning card at the bottom right of every page, and by `runProjectTask` after the capability check: a rejected key or no key refuses the run at once (measured 0.57 s, against minutes before).
- **Partial results**: a build that runs out of turns but passes the quick checks is saved as `PARTIAL` (shown like a result, with Continue = resume). Only `RESULT` fragments count as a finished build for follow-up detection, so Continue finishes the original request. *Not seen end to end - it needs a working model.*
- **Notifications**: the dock notices a running job ending and shows a system notification when the page is not in front; permission is asked when a job is minimised. *The built-in browser pane denies notifications, so this has not been seen to fire.*
- **/status** (`src/lib/system-status.ts`, `status.overview`): provider check, worker heartbeats and runtime mode, active and recently failed jobs, which preview ports answer, disk use of the runtime folders (never following the `node_modules` junctions).

## 8. Data model (`prisma/schema.prisma`, SQLite, so no enums: strings)

| Model | Purpose / key fields |
|---|---|
| `Project` | `name`, `userId`, `mode` (chat\|website\|repo, default chat), `repoUrl`, `baseBranch`, `liveFiles`, `liveProgress`, `liveSandboxUrl`, `tasteInput`, `designDirection`, `designDirectionHash` |
| `Message` | `role` USER\|ASSISTANT, `type` RESULT\|ERROR\|**CANCELLED** (the schema comment omits CANCELLED), `content` |
| `Fragment` | one per successful run (`messageId` unique): `title`, `files` Json, `diff`, `branch`, `commitSha`, `sandboxUrl`, `assetManifest`, `checksPassed`, `checksOutput` |
| `ActivityEvent` | `phase`, `label`, `detail`: the progress feed |
| `Document` | `name`, `kind`, `chars`, `text`, `chunks` (JSON) |
| `SavedComponent` | per-user memory: `name`, `kind`, `summary`, `source`, `styleKey`, `deps`, `sourceHash`, `pinned`, `usedCount` |
| `CritiqueRound` | `round`, `screenshot` (file in `.critiques/`), `verdict`, `issues` (JSON), `outcome` |
| `Settings` | per user: `provider`, `baseUrl`, `apiKey` (legacy), `apiKeys` (pool), 3 role models, `visionModel`, `githubToken`, `vercelToken`. Tokens are **never returned to the client** |
| `QualityRun` | one verification: `trigger` (build, follow-up, manual, repair, export), `status`, `outcome`, `generation`, versioned `report` JSON, counts, `stage` |
| `RepairAttempt` | per attempt: `strategy`, `targets`, `plan`, `filesChanged`, before/after blocking counts, `outcome`, `rollbackReason`, checkpoint ids |
| `Checkpoint` | `kind`, `label`, `manifest` (path → sha256), counts, `generation`; contents in `.checkpoints/blobs/` |
| `Run` | persisted run: `kind`, `status` (running, completed, failed, cancelled, interrupted), `stage`, `steps` JSON, `generation` |
| `Usage` | daily request counts (`request-quota.ts`) and shared key cooldowns (`key-cooldowns.ts`) |
| `Lesson` | lessons carried between runs (§7.21): `scope` (model/repo/project/global), `scopeKey`, `key`, `text`, `source` (observed/user), `active`, `hits`, `evidence` |

New columns: `Project.appSpec`, `Project.generation`, `Project.knownGoodCheckpointId`, `Settings.localOnly`, `Project.pausedState` (§7.21). `Message.type` may also be `PARTIAL` or `QUESTION`. Applied with `prisma db push` after backing up `dev.db`; verified on the existing DB (data intact) and on a fresh one.

Change the schema with `npx prisma db push --skip-generate && npx prisma generate`.

---

## 9. API surface

**tRPC** (`src/trpc/routers/_app.ts`, all `protectedProcedure` unless noted):
- `projects`: getOne, getMany, create (`mode`, `repoUrl`, `baseBranch`, `deferRun`), rename, remove, liveFiles, activity, critiqueRounds, cancel, restorePreview, resume, deploy, updateTaste, getTaste
- `messages`: getMany, create (starts a run)
- `settings`: get (secrets are redacted to booleans and counts), test, update (an omitted field keeps the stored value; `""` clears it)
- `components`: list, source, setPinned, remove
- `taste`: listStyles (`baseProcedure`, public)
- `quality`:
  - latest, runs, checkpoints, diff, spec: reads. Owner-checked; recover interrupted runs.
  - start (`verify` | `repair` | `export-check`, refused while a run is active), restore, updateSpec (server-validated).
- `settings.capabilities`: per-role capability assessment. `settings.update` also takes `localOnly`.

**REST routes** (`src/app/api/`): `trpc/[trpc]`, `uploads` (POST, **now auth + size check**), `uploads/[name]` (GET), `documents` (POST, auth + ownership), `critiques/[name]` (GET, auth + ownership), `quality/[name]` (GET, auth + ownership, verification screenshots), `projects/[projectId]/download` (GET, auth + ownership + **verification gate**), `connectors/fetch` (POST, **now auth + size check**).

**Pages:**
- `/`: the landing page, with a shader hero and a composer with a mode row, attachments and history.
- `/projects/[projectId]`: the chat sidebar plus the preview, files and critique panels.
- `/settings`, `/components`, `/sign-in`, `/sign-up`.

---

## 10. Configuration reference

| Variable | Code default | `.env` now | Notes |
|---|---|---|---|
| `DATABASE_URL` | — | `file:D:/pixe/prisma/dev.db` | ⚠ must be **absolute**, or the CLI and the runtime use different DBs |
| `MODEL_PROVIDER` | `ollama` | `ollama` | which provider the env model values describe |
| `REASONING_MODEL` / `CODING_MODEL` / `UTILITY_MODEL` | provider default | `pixe-qwen3:4b` | must support tool calling |
| `VISION_MODEL` | auto-detect | `qwen2.5vl:7b` | only applied when the provider is ollama (see §7.8) |
| `MODEL_BASE_URL` / `OLLAMA_BASE_URL` | provider default | unset | |
| `OPENROUTER_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | — | unset | used only when Settings has no keys |
| `AGENT_MAX_ITER` | **website 12, repo 20** | 40 | network turn budget |
| `AGENT_MAX_TOKENS` | 8192 | 8192 | per-call cap; ≤ 4096 switches to the compact website prompt |
| `ENABLE_PLAN_PASS` | true | true | ⚠ breaks small local models (coder wrote 6 files without a planner, 0 with one). Set false on Ollama |
| `ENABLE_DESIGN_PASS` | true | true | roughly doubles LLM calls |
| `ENABLE_TASTE_ENGINE` | true | unset | gates only the LLM refinement; the deterministic path always runs |
| `ENABLE_VISUAL_CRITIQUE` | true | unset | |
| `VISUAL_CRITIQUE_ROUNDS` | 2 (clamped 0–3) | unset | |
| `VISUAL_REFINEMENT_MAX_ITER` | 6 | unset | |
| `VISION_TIMEOUT_MS` / `VISION_MAX_TOKENS` | 120000 / 3072 | unset | |
| `PROVIDER_MIN_INTERVAL_MS` | **4500** | 250 | spacing for non-local providers; 4500 suits about 15 rpm |
| `PROVIDER_MAX_RETRIES` | 4 | unset | |
| `SANDBOX_PROVIDER` | ⚠ **`e2b`** | `local` | read at module load (trap T12) |
| `SANDBOX_PORT` | 3100 | 3100 | base preview port |
| `MAX_LIVE_PREVIEWS` | 3 | unset | |
| `PIXE_BASH` | `C:/Program Files/Git/bin/bash.exe` | unset | |
| `NEXT_PUBLIC_APP_URL` | — | `http://localhost:3001` | server-side tRPC calls |
| `TWENTYFIRST_API_KEY` | — | set | enables the 21st.dev tools |
| `UNSPLASH_ACCESS_KEY` | — | unset | Openverse is used instead |
| `MAX_SCOUTED_ASSETS` | 6 | unset | |
| `GITHUB_TOKEN` / `VERCEL_TOKEN` | — | unset | fallbacks for the per-user Settings tokens |
| Clerk keys | — | commented out | keyless dev mode |
| `INNGEST_DEV`, `FREE_CREDITS`, `PRO_CREDITS` | — | set | **dead**: read nowhere |
| `ENABLE_REPAIR` | true | unset | the repair loop at the end of a build (verification always runs) |
| `REPAIR_MAX_ATTEMPTS` / `REPAIR_TIMEOUT_MS` / `REPAIR_AGENT_MAX_ITER` | 3 / 20 min / 10 | unset | repair budget |
| `OLLAMA_CONTEXT_LENGTH` | 4096 | unset | what the capability check assumes when a model has no `num_ctx` |
| `PIXE_CHECKPOINT_DIR` | `.checkpoints` | unset | blob store location (tests use a temp dir) |
| `E2E_AGENT` / `E2E_KEEP` | — | unset | end-to-end suite: run the model-driven repair step / keep the export directory |
| `PIXE_TRACE_DIR` / `PIXE_TRACE_KEEP` / `PIXE_TRACE_BODIES` / `PIXE_TRACE` | `.traces` / 25 / on / on | unset | per-run call traces (§7.21); `PIXE_TRACE=off` disables |
| `PIXE_DEFAULT_CONTEXT` | 32768 | unset | context window assumed when the provider does not say |
| `PIXE_PROMPT_ABLATE` | — | unset | comma list of prompt section ids to remove (evals) |
| `PIXE_ALLOW_QUESTIONS` | true | unset | `false` removes `askUser` |
| `PIXE_LESSONS` | on | unset | `off`: lessons neither read nor written |
| `PIXE_NO_EXTERNAL_SERVICES` | false | unset | `true`: no component search or photo download (evals) |
| `PIXE_REPO_INSTRUCTIONS_CHARS` / `PIXE_LESSONS_CHARS` | 6000 / 1200 | unset | prompt budgets for §7.21 |
| `PIXE_PHASE_SCOPE` / `PIXE_CHECKLIST` / `PIXE_SKILLS` | on | unset | `off` disables phase-scoped history / the checklist / skills (§7.22), for eval comparisons |
| `PIXE_SKILLS_DIR` | `src/skills` | unset | where shipped skills are read from |
| `PIXE_CHAT_DATA_DIR` | `.chat-data` | unset | chat data files, analysis runs, charts, documents (§7.23) |
| `PIXE_SANDBOX_TIMEOUT_MS` | 30000 | unset | time limit for one analysis script |
| `SEARXNG_URL` | — | unset | a self-hosted SearXNG for general web search in research (Wikipedia and arXiv need nothing) |

---

## 11. Codebase conventions (match these)

- **Comments explain *why*, usually by naming the failure that motivated the code.** This is the strongest convention in the repo, and the main reason it is navigable. When you fix something non-obvious, write down the failure.
- **Feature slices:** `src/modules/<feature>/{server/procedures.ts, ui/}`. Register each router in `src/trpc/routers/_app.ts`.
- **Writes are scoped by owner in the same statement:** `updateMany`/`deleteMany` with `where: { id, userId }`. There is no check-then-write.
- **Secrets never reach the client.** Report `hasXToken` or a key count, never the value. Keys are never put inside a pipeline "step" result.
- **Tool schemas always go through `toolParams()`.** Use `.nullable()`, never `.optional()` (trap T5).
- **Quality features never fail a build:** try/catch, a warning in the log, a safe default, and a reason in the activity feed.
- **Paths are validated before use:** `resolveLocalPath`, `resolveInRepo`, `workspaceSlug`, and strict filename regexes in the routes. Resolve the path, then check it stays inside its root.
- **Runtime files go in dot-directories** (`.uploads/`, `.critiques/`), are served through an API route with a strict name regex, and are gitignored. Never put them in `public/`.
- **Tests cover pure logic**, and they assert the property that matters, not the bound (trap T6).
- **Commit messages** are plain-English outcomes ("Make a generated site actually load its stylesheet").

---

## 12. Traps (read before debugging)

| # | Trap |
|---|---|
| T1 | **A feature can be implemented, logging, and never run.** "Never fail the build" hides outages. For example, the critique loop was dead for weeks because no model matched the vision regex. Check the activity log for its phase, and check its preconditions. |
| T2 | **Never delete a file a dev server is watching.** Deleting `app/layout.tsx` under Turbopack makes every request 500, permanently, even after the file is back. Overwrite in place. |
| T3 | **An unstyled site passes tsc + HTTP.** A layout that drops `import "./globals.css"` still compiles and serves 200. And a missing `tw-animate-css` makes Turbopack *panic* ("…leaves the filesystem root") instead of reporting a missing module. It is guarded at write time, at restore time, in verification, and by healing. |
| T4 | **agent-kit orders conversations backwards** (`prompt.concat(history)`), so the model answers the *previous* message. Use `conversationMessages()` + `run(CONVERSATION_INPUT, {state})`. Test with **≥ 3 turns**. |
| T5 | **OpenAI strict function calling forbids optional fields.** `toolParams()` throws on `.optional()` at construction time. |
| T6 | **Bound tests pass on truncated output.** Assert `!brief.endsWith("…")`, not just `length ≤ BUDGET`. |
| T7 | **Composed prompts can contradict themselves.** The anti-patterns once banned violet gradients while the default style's accent was violet. |
| T8 | **Ollama silently truncates prompts to 4,096 tokens.** The tool instructions fall off and the agent writes nothing. Always create local models from a Modelfile with `num_ctx`, and check with `ollama ps`. |
| T9 | **Strict parsing of small-model output throws away usable results.** For example, a verdict of `"cat"` arrived alongside good issues. Derive the field leniently, but still don't treat `{}` as approval. |
| T10 | **"Already exists" means success.** Idempotent operations need their success-on-repeat path tested, and that path must still push. |
| T11 | **Pre-existing failures get blamed on the agent.** Repo mode compares checks against a baseline. |
| T12 | **Env loading order.** `sandbox.ts` reads `SANDBOX_PROVIDER` at import time, and its code default is `e2b`. ESM hoists imports above `dotenv.config()`, so scripts and tests must pass env **on the command line**. Vitest does **not** load `.env`, so DB tests need `DATABASE_URL` passed explicitly. |
| T13 | **Prisma:** `db push`, not `migrate dev`. Never edit `src/generated/`. |
| T14 | **qwen3 with `reasoning_effort:"none"`** stops emitting tool calls (0/3 vs 3/3). Budget tokens for thinking instead. |
| T15 | **A stale `tsconfig.tsbuildinfo` can hide type errors.** Use `--incremental false` when in doubt. |
| T16 | **The dev process itself:** batch-save patch scripts can discard earlier edits, and shell heredocs mangle escape sequences. Use a real edit tool. |
| T17 | **Child processes inherit the parent's environment.** A generated app's `prisma db push --accept-data-loss` read Pixe's `DATABASE_URL` from the environment (it takes precedence over `.env`) and dropped Pixe's tables - caught by the e2e suite on its throwaway DB. Every spawn now uses `childEnv()`, which strips Pixe's database URL, keys and tokens. |
| T18 | **webpack cannot resolve `node_modules` through a junction to another drive** ("Can't resolve './D:/...'"). Workspaces, build copies and export checks all live under `.local-sandbox/` on the template's drive. |
| T19 | **Cold compiles are slow on this machine** - a fresh workspace took 76-316 s to compile its first page. Verification timeouts are sized for that (90 s per browser navigation, 10 min for `next build`). |
| T20 | **A JSON-with-comments parser must know about strings.** tsconfig's `"@/*"` contains `/*`; a regex stripper reported valid config as broken. |
| T21 | **`agent.run(input, { maxIter })` drops tool results between iterations** (agent-kit keeps only the model's output as history). The model never sees what a tool returned, and an OpenAI-compatible provider rejects the next request ("Provider returned error"). Multi-step single agents run through `runAgentToCompletion` (`src/agent/agent-loop.ts`), a one-agent network with a deterministic router. `agent-loop.test.ts` fails on the bare pattern. |
| T23 | **Windows can run out of room to create processes** (`0xC0000142`, STATUS_DLL_INIT_FAILED, typically desktop-heap exhaustion after many console processes). Seen mid-e2e: every `bash` spawn failed for minutes. Three fixes:<br>- every spawn sets `windowsHide: true`;<br>- a process that failed to *start* is retried (`failedToStart`, `SPAWN_RETRY_DELAYS_MS`);<br>- a check whose command never ran reports `error`, never `passed`. Before this fix the type check read the empty output as clean.<br>A workspace listing that fails throws instead of returning an empty snapshot, because an empty "before" would make a rollback delete the project's files. |
| T24 | **Under Git Bash, killing the shell does not kill what it started.** MSYS bash breaks the Windows parent chain (a forked shell reports a parent pid that no longer exists), so `taskkill /T` on the `bash.exe` launcher stops only its direct children. The export check left `next start` serving after every run. `src/lib/process-tree.ts` lists the whole tree before killing anything and also kills whatever listens on the server's port. The export check and the isolated build run in the native shell, where the links hold. Repo-mode commands still run under `bash -lc` and are stopped by tree walk only (`process-tree.test.ts` covers both shapes).<br>**The reverse danger is pid reuse.** Windows recycles pids fast, and an orphan keeps naming its dead parent's pid. A first version walked from a pid that had already exited and could match an unrelated orphan, such as a dev server whose terminal was closed. A Pixe dev server on this machine did stop during that session; the cause was not established. The walk now starts only from live processes, follows a link only when the child started after the parent, and does not use `taskkill /T`, whose own walk is unchecked. |
| T22 | **Tools resolve upward into Pixe's own tree.** Anything run under `D:/pixe/...` (workspaces, build copies) finds Pixe's `eslint.config.mjs` and `node_modules` when walking up. That makes `next build` fail on Pixe's lint rules, and an undeclared package resolves when it would not in a download. The verification build uses `next build --no-lint` (a downloaded project has no ESLint setup), and the export check runs in the OS temp directory. |
| T25 | **Previews inherited Turbopack from Pixe.** `next dev --turbopack` sets `TURBOPACK=1`, and a preview's plain `next dev` then ran under Turbopack, which does not follow the workspace's `node_modules` junction and panics with "Next.js package not found" before serving anything. `childEnv()` strips `TURBOPACK*` and `NEXT_PRIVATE_*`; previews run on webpack. |
| T26 | **(Avoided by local sign-in mode, §7.19.) Clerk keyless redirect loop on a full page load.** In the browser pane, loading a project URL directly bounced between localhost:3001 and `full-teal-10.accounts.dev` ("Refreshing the session token resulted in an infinite redirect loop"), while in-app navigation stayed signed in. The keys match and are valid and the clock is right; the cause was not established. |
| T27 | **A check right after a write can catch a half-rebuilt bundle** ("threw in the browser: Invalid or unexpected token"). `verifyInBackground` waits and requests the page first. |
| T28 | **`instrumentation.ts` is also compiled for the edge runtime.** Only `if (process.env.NEXT_RUNTIME === "nodejs") { await import(...) }` lets webpack drop the Node-only import from the edge bundle; an early `return` did not, the whole agent pipeline landed in it, and the production build failed in the minifier with an error from its own error handler ("_webpack.WebpackError is not a constructor"). |
| T29 | **Prisma queries are lazy.** `void prisma.x.update(...)` never runs - nothing called `.then`. Seen in a test that waited for an update that was never sent. |

---

## 13. Testing

- **Unit and integration suite** (`npx vitest run`, which is `npm test`): 341 tests in 44 files (2026-11-21). Files named `_*.test.ts` are excluded by `vitest.config.mts`, so a scratch probe must not start with an underscore. It covers:
  - the earlier pure-logic tests (taste, spec-detect, routes, component memory, deploy, archive, model, capabilities, vision);
  - verification aggregation, classification and JSONC parsing;
  - checkpoints on disk, with a temp DB, including rollback and conflict refusal;
  - the repair loop (applied, reverted, conflict, deterministic, generation takeover, incapable model);
  - the capability policy and local-only rules;
  - the export gate, run recovery and ownership through the real tRPC router (`guards.test.ts`);
  - local-first dispatch with no cloud credentials (`dispatch.test.ts`);
  - the scrubbed child environment, and stopping a server several processes deep (by pid through npm, by port under Git Bash);
  - the generator: specs, merging, consistency, and **generated apps compiled with `tsc` against the real template**;
  - the generated SSRF-guarded HTTP module against a local server;
  - archive exclusions and setup docs, and the repo check mapping.
- **Integration-test databases:** `src/test/helpers.ts` gives each one a fresh SQLite DB (`useTempDatabase`) and a directory-backed sandbox. Modules that touch Prisma are imported after it, because Vitest does not load `.env`.
- **End-to-end** (`npx vitest run --config vitest.e2e.config.mts`, tens of minutes, needs the network for npm):
  - `src/e2e/fullstack.e2e.test.ts` generates a customer manager with sign-in into a real workspace and runs the full verification.
  - It then breaks it and repairs it deterministically, rolls back a deliberately bad repair, optionally runs the model-driven repair (`E2E_AGENT=1`), restores the known-good version, and runs the export check (clean `npm install`, build, start, `npm test`, browser acceptance).
  - It uses its own DB under `.local-sandbox/e2e/`.
  - **What the runs showed (2026-10-23):**
    - Generation, full verification (57 checks), the deterministic stylesheet repair, rollback of a bad repair, restore and the export check pass. The export check (clean install, `prisma db push`, production build, start, 5 routes, the app's own 5 `node:test` tests, browser checks, all 9 acceptance flows) passed in runs 5 and 7.
    - The model-driven repair, on free OpenRouter models (nemotron, qwen), has not fixed the broken import in any run. Run 5: no change, then a provider error. Run 7: it rewrote the form, fixed two routes and introduced type errors, and was kept under the old keep rule - the reason for the rule change above. The test accepts any honest, recorded outcome; it does not require the model to succeed.
    - Run 8 (final, after the keep-rule change): 6/6. Every model attempt that added type errors was rolled back with the new reason ("It broke typescript (new: …)"), and the deliberately bad repair now names the error it introduced.
    - Runs 7 and 8's re-verification before export each failed one step on a 45 s timeout on the dev server (`customers:create` at the redirect, `customers:update` at the fill), after the agent's broken versions had been recompiled and restored. The same flows passed against the production build in the export check. Run 8 overlapped a CPU-heavy game on the machine. `update` now gets the same single, labelled retry as the other side-effect-free steps; create does not, since it can fail after submitting. That retry has not been through an e2e run yet.
    - Run 6 died mid-run ("Worker exited unexpectedly"), with no crash logged. Not explained.
- **Harnesses excluded from the default run:**
  - `src/lib/_build.test.ts` is a real-build harness with a hardcoded Clerk user id; it needs env on the command line (T12).
  - `src/lib/_watch.test.ts` prints that build's progress.
  - Both, and `*.e2e.test.ts`, are excluded by `vitest.config.mts`.
- `vitest.config.mts` sets `css.postcss.plugins = []`. Without it, Vite trips over Tailwind v4's PostCSS config.

---

## 14. Known issues and loose ends

**Fixed on 2026-10-23** (they were found while writing the first version of this file):
- The critique "revert" was in memory only; it now restores on disk through a checkpoint (§7.12).
- Issue selection now really takes the five most severe issues.
- The website prompts named `readFiles`; they now name `readFile({ files: [...] })`.
- `POST /api/uploads` and `POST /api/connectors/fetch` now require sign-in and bound the body size.
- The stale schema comments are corrected.
- `@modelcontextprotocol/sdk` is now declared in `package.json` (^1.21.1, the version agent-kit already installed).
- The export check no longer leaves `next start` running after it finishes (T24).
- `step.run` was a pass-through stub. It now records stages, and interrupted runs are detected (§7.15) - still not replay.

**Still open:**
1. ~~Taste editing has no UI.~~ **Fixed 2026-11-21** (§7.20).
10. ~~**Preview servers listen on every interface.**~~ **Fixed 2026-12-01.** Previews run `next dev -H $PIXE_PREVIEW_HOST` (default `127.0.0.1`); Pixe's own probes, the runtime checks, the export check and the tunnel connect to `127.0.0.1`. `npm run dev` binds `127.0.0.1` too - the middleware's Host check alone never was a guard, since a client on the network sets its own Host header. `PIXE_PREVIEW_HOST=0.0.0.0` opts back in to network previews, and the Share menu says which state it is in.
11. **Seen end to end 2026-12-01:**
   - The "Run on <model>" offer: an expired OpenRouter key failed a chat message, the offer appeared, and pressing it answered on `pixe-qwen3:4b`.
   - A public tunnel: `cloudflared` 2026.11.2 served a preview at a trycloudflare.com address (HTTP 200 from outside), and stopping it ended the process (the address then returns 530). `findCloudflared` also looks where the Windows installer puts it, since a winget install only updates PATH for new processes.
   - **Still not seen:** the pull request button on real data, and starter templates. Both need a build mode to succeed first: components are harvested only from a website build that passes verification, and a branch is pushed only by a repo run that does.
2. **The repair agent has not been shown to fix anything with a real model.** The deterministic repairs and the keep/rollback machinery are what is verified. Note that until 2026-12-01 every local-model agent turn after the first phase came back empty (item 12), so earlier "the model can't do it" conclusions about the build modes are void.
3. ~~**Code defaults disagree with `.env`.**~~ **Fixed 2026-12-01:** `AGENT_MAX_ITER` defaults to 40 in both runners, `SANDBOX_PROVIDER` to `local`, sign-in to local mode (`NEXT_PUBLIC_PIXE_AUTH=clerk` opts in to Clerk), and `PIXE_BASH` to the system bash outside Windows. `PROVIDER_MIN_INTERVAL_MS` stays 4500 by default - safe for free tiers - and `.env.example` says 250 is fine on paid keys.
4. **A website run reads the owner's Settings row several times.** Harmless.
5. ~~Repo mode's router re-selects `edit-agent` whenever `checksPassed === false`, ignoring `EDIT_ATTEMPT_LIMIT`.~~ **Fixed 2026-11-21.** Both "checks still red" and "nothing changed yet" re-selected the editor with no limit, so a stuck run used all 40 turns. The decision is now the pure, fully bounded `chooseRepoPhase()` (`run-task.ts`), tested in `run-task.test.ts`; the old logic was confirmed never to stop in either case.
6. **Local models installed (2026-12-01):**
   - `pixe-qwen3:4b`: 8k context, 100% GPU.
   - `pixe-qwen2.5-coder:7b`: 8k context, about 21% spilled to CPU.
   Their Modelfiles are in `ollama/`. Pixe Bench results are in `bench/results/`.
12. ~~**Local models replied with nothing.**~~ **Fixed 2026-12-01.** Pixe Bench traces showed 16 of 19 replies empty on two models.
   - Cause: each agent's conversation ended on an assistant message (the previous phase's report, which `scopeHistory` keeps as assistant text), so the model had nothing to add. The request was also sent twice.
   - Fix: `endOnUserTurn` (`phase-history.ts`) drops the duplicate and hands the turn back with a user message. Runners can make that message specific (`continueTurn`); the repo editor is told plainly when nothing has changed yet.
   - Also fixed: tool calls written as text are now turned into real calls (`textToolCalls`, `tool-json.ts`).
13. **Repo mode on a local 7B model (2026-12-02).** Pixe Bench `repo-bugfix` now passes 5/5 on `qwen2.5-coder:7b`, the first repo-mode pass on any model. Each fix below came from reading a run's trace:
   - **The request went to the model twice.** The history was loaded after the new message was saved, then the message was appended again. `conversationMessages` now drops the trailing copy.
   - **The editor was never shown the files its plan named.** A backspace character sat where `\b` was meant in the file-name pattern; one more was in `projects/server/procedures.ts`. `src/lib/no-control-chars.test.ts` now fails on any control character in the source.
   - **Correct edits were refused on Windows.** Git checks files out with CRLF line endings, and models write LF. `applyEdit` (`src/lib/text-edit.ts`) retries in the file's own line ending, and now inserts `$` characters literally.
   - **More text formats for tool calls.** Tool-named tags (`<editFile>{…}</editFile>`) and any single wrapper tag around `{name, arguments}` (`<task>`) are now recovered.
   - **Slow local calls died at 300 s.** That is Node's default `fetch` limit. An `undici` dispatcher now raises it to `PIXE_MODEL_TIMEOUT_MS` (30 minutes by default).
   - **Made-up paths.** A path like `src/text.js` for a root `text.js` is resolved to the real file in both `editFile`'s error message and the hand-back.
   - **No more trusting "done" without checks.** When the editor writes `<task_summary>` with changes made and no checks run, the harness runs them itself. A failure is handed back with the checks' output.
   - **No false "checks passed".** A check that was failing before the change is no longer excused when the request is to make the checks pass (`asksToFixChecks`). It reported "passed" for a change that fixed nothing.
7. **UI panels: partly verified 2026-11-21** (local sign-in now lets an automated browser in). Settings (key pool, resting keys, vision model), `/status`, and a project's Preview/Checks/History/Spec tabs render with no console errors. Not yet seen: the export dialogs, a Checks panel with real results, History diffing between two versions, a running preview.
8. **The generic form smoke test can misjudge** a `noValidate` form that shows its errors without `role="alert"` or `aria-invalid`. It is warning-level only.
9. **No quality evaluation exists:** no ablation, no baseline, no human rating. See `docs/PIXE-RESEARCH-CONTEXT.md` §17.

**Dead code and housekeeping**
- **Dead code:**
  - ~~the `inngest` package and `rate-limiter-flexible`~~ (removed 2026-12-01)
  - ~~the `Usage` model~~ (now used: daily request counts in `request-quota.ts`, shared key cooldowns in `key-cooldowns.ts`)
  - `INNGEST_DEV`, `FREE_CREDITS`, `PRO_CREDITS`
  - ~~`resolveVisionModel()`~~ (removed 2026-12-01)
- **Repo clutter:** cleaned 2026-12-01 - a real README, `LICENSE` (MIT), `.env.example`, CI (`.github/workflows/ci.yml`); `r.txt`, `_tmp_latest.mts` and `.backup-prepivot/` removed, and the account ids they and two test files held scrubbed from the unpushed history. `.local-sandbox/app` (the pre-refactor single workspace, gitignored) is left in place.

---

## 15. Recipes

- **Add a design style:**
  - Add a `StyleDefinition` in `src/lib/taste/style-library.ts`, and **include `signatureComponents` + `motionSpec`**. Without them the style describes a feeling and produces an ordinary page.
  - Add a pairing in `typography-pairings.ts`.
  - Check it doesn't contradict `GLOBAL_ANTI_PATTERNS` (T7).
  - Per-style `avoid` entries are hyphenated keys; the global ones are prose.
  - `docs/taste-engine.md` has the full walkthrough.
- **Add a cliché detector:** add a `code`, `description`, `severity` and regex in `anti-cliche.ts`, plus a test case. It is picked up automatically by the design prompt, `critiqueDesign` and the vision call.
- **Add a provider:**
  - Add it to `PROVIDERS` and `PROVIDER_INFO` in `providers.ts`.
  - If it isn't OpenAI-compatible, add an adapter branch in `model.ts` and in `vision-client.ts`.
  - If it publishes a capability catalogue, add it to `HAS_CATALOGUE` in `model-capabilities.ts`.
- **Add a website agent:**
  - Use `createAgent` in `run-website-task.ts`, add a state flag and a router branch, and add a prompt in `prompt-website.ts` plus a composer in `taste-prompt.ts`.
  - First ask whether it could run **outside** the network, where it costs no turns.
- **Add a tRPC procedure:** use a `protectedProcedure` with zod input, scope writes by `ctx.auth.userId` in the same statement, and register the router.
- **Add a Prisma model:** edit the schema, then `npx prisma db push --skip-generate && npx prisma generate`.

**Debugging**
- **A build wrote no files:**
  1. Check which provider and model are active. The Settings row wins over `.env`.
  2. Check `ENABLE_PLAN_PASS` if the model is small or local.
  3. Check `num_ctx` (T8).
  4. Check whether the OpenRouter daily quota is used up.
  5. Read the project's `ActivityEvent` rows.
- **The preview is 500 or blank:** read `.local-sandbox/projects/<slug>/dev-server.log`, look for the T3 panic, and check the globals.css import. A server answering 500 forever is wedged (T2).
- **The critique never runs:** the activity log says "Skipped the visual review" plus the reason. Check `CritiqueRound` rows.
- **Chat replies are one turn behind:** T4.
- **The provider rejects a tool:** T5.
- **Which port is a project on:** `.local-sandbox/ports.json`, keyed by slug.
- **Inspect the DB:**
```bash
npx prisma studio
```

---

## 16. Other documents in the repo

- `docs/PIXE-CONTEXT.md` (2026-10-17): the longer operational handoff. Its broad content is still right, but parts are stale:
  - It says the asset scout needs Unsplash.
  - It says the active model is `pixe-qwen3:4b`.
  - It has 94 tests.
  - It leaves out the browser runtime check, spec coverage and catalogue-based vision detection.
- `docs/PIXE-RESEARCH-CONTEXT.md`: the academic framing (contributions, related work, failure taxonomy, evaluation plan). Use it when writing about the system.
- `docs/taste-engine.md`: the Taste Engine's design doc and how-to guides.
