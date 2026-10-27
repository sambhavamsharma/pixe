# Pixe: A Multi-Agent System for Generating, Critiquing and Maintaining Web Applications Under Local-Model Constraints

**Research context document.** This is a complete technical and empirical description of the Pixe system, written as source material for a research paper. It records what the system does, why each design decision was made, what was measured, and — importantly — what was *not* measured. Claims that are unverified are marked as such.

- **Repository:** `D:\pixe`
- **Branch at time of writing:** `feat/repo-agent-pivot`
- **Commits:** 117
- **Hand-written source:** ~21,600 lines TypeScript/TSX across 181 files (excluding generated Prisma client and vendored shadcn/ui primitives)
- **Automated tests:** 94 passing across 14 test files
- **Context:** undergraduate Major Project

---

## Table of contents

1. [Problem statement](#1-problem-statement)
2. [Contributions](#2-contributions)
3. [Related work and positioning](#3-related-work-and-positioning)
4. [System overview](#4-system-overview)
5. [The three modes](#5-the-three-modes)
6. [Agent inventory — an honest tally](#6-agent-inventory--an-honest-tally)
7. [The Taste Engine](#7-the-taste-engine)
8. [The Visual Critique Loop](#8-the-visual-critique-loop)
9. [Component Memory](#9-component-memory)
10. [Document RAG without embeddings](#10-document-rag-without-embeddings)
11. [Execution substrate: the sandbox](#11-execution-substrate-the-sandbox)
12. [Repository mode and integration validation](#12-repository-mode-and-integration-validation)
13. [Model abstraction and provider portability](#13-model-abstraction-and-provider-portability)
14. [Deployment and export](#14-deployment-and-export)
15. [Security posture](#15-security-posture)
16. [Empirical findings: a failure taxonomy](#16-empirical-findings-a-failure-taxonomy)
17. [Evaluation status — what is and is not measured](#17-evaluation-status--what-is-and-is-not-measured)
18. [Limitations](#18-limitations)
19. [Future work](#19-future-work)
20. [Appendices](#20-appendices)

---

## 1. Problem statement

AI code-generation products that build whole web applications from a prompt (v0, Lovable, Bolt, Replit Agent) share three properties:

1. **They depend on frontier hosted models.** Quality degrades sharply without them.
2. **They produce generic output.** A recognisable "AI website" aesthetic: centred hero, three feature cards, violet gradient, rounded everything.
3. **They do not accumulate quality.** Each generation starts from zero; a good result is not reusable.

Pixe investigates whether a multi-agent architecture with *externalised, deterministic design knowledge* and *persistent memory* can mitigate all three — specifically whether the burden of "taste" and "correctness" can be moved out of model weights and into inspectable program structure, such that a small locally-run model produces usefully better output than it would unaided.

The research question, stated precisely:

> When the generating model is weak, how much of the quality gap can be closed by (a) deterministic design knowledge injected as structured prompt content, (b) mechanical verification loops that reject bad output, and (c) cross-session memory of prior successful artefacts — rather than by a stronger model?

A secondary, methodological question emerged during development and is arguably the more transferable contribution:

> What failure modes appear when an agent pipeline designed against frontier models is run against a 4-billion-parameter local model, and which are architectural rather than capability-related?

The system also deliberately targets a **zero-API-cost configuration**: local Ollama models, lexical retrieval instead of embeddings, free image sources. This is a hard constraint, not a preference, and it shapes several designs (notably §10).

### Hardware and model constraints (material to all results)

The development and test machine runs Windows 11 with Ollama. Primary configured models:

| Role | Model | Notes |
|---|---|---|
| Reasoning / Coding / Utility | `pixe-qwen3:4b` | 4B parameters, custom Modelfile raising context window |
| Vision (critique) | `qwen2.5vl:7b` | 7B vision-language model |

This is a severe constraint and is the single most important caveat on every qualitative claim in this document. A 4B model cannot reliably author, for example, a cursor-tracking spotlight card driven by CSS custom properties, regardless of how precisely it is instructed. Several subsystems described below are therefore **architecturally complete and verified by unit test, but have not been shown to produce frontier-quality output on this hardware.** The architecture is the contribution; the output ceiling is the model's.

---

## 2. Contributions

**C1. Externalised design knowledge ("the Taste Engine").** A 1,705-line deterministic module encoding seven named design styles, typography pairings, industry guidance and nine global anti-patterns, which resolves a user's style input into a *Design Direction* and a concrete *Design System*, then composes a bounded (≤3,200 char) "Design Brief" injected into agent prompts. The resolution is pure and total — it cannot fail — with an optional single LLM refinement layered on top. §7

**C2. A distinction between describing a result and naming a buildable artefact.** The empirically central finding of the design work: briefs describing *how a page should feel* ("layered depth and purposeful motion") are followed faithfully and still produce ordinary pages, because such a phrase is a description of an outcome, not an instruction. Adding `signatureComponents` — named, buildable patterns ("spotlight card whose border lights up radially following the cursor, driven by CSS variables set on mouse move") — and `motionSpec` (easing curve, duration band, reveal trigger convention) changes what gets built. §7.4

**C3. A vision-model critique loop with full provenance.** Screenshot → vision-model review against the brief → targeted refinement → re-verification, with rollback when a refinement breaks the build, and every round persisted (image, verdict, issues, outcome) for inspection. §8

**C4. Cross-project component memory.** Components from builds that *verified* are harvested, classified, deduplicated by content hash, and retrieved lexically by later builds — with a curation UI, because an append-only memory degrades. §9

**C5. Zero-cost document RAG.** BM25 lexical retrieval with structure-aware chunking, multi-question decomposition, and a guarantee that an attached document is never unused. No embedding service, no API key. §10

**C6. A failure taxonomy for agent pipelines under weak models.** Fifteen documented, reproduced failure modes with root causes, several of which are architectural and would not be found by testing against frontier models. §16

---

## 3. Related work and positioning

| System | Approach | Difference from Pixe |
|---|---|---|
| v0.dev, Lovable, Bolt.new | Hosted frontier model, single or lightly-staged generation | Pixe externalises design knowledge deterministically and targets local models |
| Devin, SWE-agent, OpenHands | Autonomous software engineering on existing repos | Pixe's repo mode is narrower but adds *integration validation* (§12); Pixe also does greenfield generation |
| AutoGPT / BabyAGI lineage | Open-ended goal decomposition | Pixe's routing is a deterministic state machine, not model-chosen |
| RAG-Anything (HKUDS) | Multimodal RAG with embeddings + knowledge graph | Pixe's retrieval is lexical by design, for zero cost; RAG-Anything informed the chunking and multi-question handling |
| Design systems as code (Tailwind, shadcn/ui) | Reusable primitives | Pixe treats *taste* as data: styles, anti-patterns and component vocabularies are a queryable library |

**Closest framing in the literature:** this is a *neuro-symbolic* system. Design judgement and correctness criteria are symbolic (deterministic resolution, regex cliché detectors, mechanical route checks, git-level conflict detection); generation and visual judgement are neural. The hypothesis is that the symbolic half can substitute for model capability.

**Honest positioning:** Pixe does not outperform v0 or Lovable. It is not a competitor system. Its interest is architectural and empirical — what structure is required for a weak model to behave, and what breaks when you try.

---

## 4. System overview

### 4.1 Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 15.3.4, App Router, Turbopack |
| UI | React 19, TypeScript 5.9, Tailwind CSS 4, shadcn/ui, framer-motion 12 |
| API | tRPC 11.7 + TanStack Query 5.90 |
| Data | Prisma 6.19 + SQLite |
| Auth | Clerk 6.35 (keyless mode in development) |
| Agents | `@inngest/agent-kit` 0.13.2 |
| Execution | Local Next.js workspaces, or E2B cloud sandboxes |
| Browser automation | Playwright 1.49 (screenshots) |
| Document parsing | `unpdf` 1.8 (PDF), `mammoth` 1.12 (DOCX) |
| Testing | Vitest 2.1.9 + `vite-tsconfig-paths` |

### 4.2 A critical architectural note

`@inngest/agent-kit` is used as an **in-process agent loop only**. The Inngest *runtime* (durable step execution, retries, observability) is **not** used. The pipeline substitutes a stub:

```ts
const step = {
  run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn(),
};
```

**Consequence, and a limitation a paper must state:** the `step.run` call sites remain as documentation of intended durability boundaries, but nothing is actually durable. A crashed run is lost. Resume-after-stop (§11.5) is reconstructed from persisted database state, not from step replay. Migrating to the real Inngest runtime is listed as future work (§19).

### 4.3 Request lifecycle

```
User message
  → tRPC mutation (validate ≤60,000 chars, persist Message)
  → mode dispatch (chat | website | repo)
  → [website] Taste Engine resolution (deterministic; cached by input hash)
  → [website] Asset Scout (optional, config-gated)
  → agent network loop (deterministic router selects next agent per turn)
  → mechanical verification (tsc + HTTP route checks | repo integration checks)
  → [website] Visual Critique Loop (0–3 rounds, outside the network)
  → [website] Component harvest (gated on verification passing)
  → Fragment persisted; ActivityEvents streamed throughout
```

### 4.4 Progress observability

Because a build takes minutes, three `Project` columns carry in-flight state so the UI is never a bare spinner:

- `liveFiles` — JSON path→contents of files written *so far* this run
- `liveProgress` — `{ turn, max, startedAt }`; turn count is the only honest progress measure an agent loop has, and `startedAt` is what makes an estimate possible
- `liveSandboxUrl` — the preview URL, recorded immediately on sandbox creation rather than at run end, so the user watches the site being built

Plus an `ActivityEvent` table: an append-only phase/label/detail trace, polled by the client.

---

## 5. The three modes

### 5.1 Chat mode

Plain conversation, no tools, no sandbox. One agent. Optionally augmented with document RAG (§10). Exists partly as a control condition: it isolates conversation-management correctness from generation.

### 5.2 Website mode

Greenfield Next.js application generation into a sandbox with live preview. The most elaborate pipeline: Taste Engine, five networked agents, mechanical verification, design pass, visual critique, component harvest, archive export, Vercel deployment.

Includes a **spec mode** bypass: `isPrescriptiveSpec()` (§20.3) detects when a prompt is already a full specification (≥1,500 chars and ≥3 of several signals — explicit CSS, markup, asset URLs, exact copy). In spec mode the Taste Engine, design pass, visual critique and component harvest are all skipped. Rationale: when the user has already decided every visual question, a design pass can only damage the result, and harvesting components would store transcriptions of someone else's spec as if they were this account's own design decisions.

### 5.3 Repository mode

Works on an existing Git repository. The workspace is a clone that **persists across messages**, so follow-ups build on prior changes. Produces a branch, a diff, and — distinctively — an integration report (§12). Nothing is pushed without explicit user action.

---

## 6. Agent inventory — an honest tally

"Multi-agent" is frequently overclaimed. This section is deliberately precise about what counts.

### 6.1 Website mode — 9 distinct LLM roles

**Five inside the `coding-agent-network`,** selected by a deterministic router:

| Agent | Responsibility | Tools |
|---|---|---|
| `planning-agent` | Decide page structure and routes before any code | terminal, readFile |
| `scaffold-agent` | Shared shell: layout, nav, footer | createOrUpdateFiles, readFile, + component sources, + component memory |
| `code-agent` | Write the pages | terminal, createOrUpdateFiles, readFile, verifyApp, + component sources, + component memory |
| `qa-agent` | Repair a failing build (bounded by `QA_ATTEMPT_LIMIT`, then control returns to `code-agent`) | terminal, createOrUpdateFiles, readFile, verifyApp |
| `design-agent` | De-generify the look; self-verify via `critiqueDesign` | terminal, createOrUpdateFiles, readFile, verifyApp, critiqueDesign, + component sources, + component memory |

**Four outside the network** (so they cost zero turns from `AGENT_MAX_ITER`):

| Agent | Responsibility |
|---|---|
| `taste-agent` | Optional single-shot refinement of the deterministic Design Direction |
| `visual-refinement-agent` | Apply the specific fixes a screenshot review named |
| `fragment-title-generator` | Name the build |
| `response-generator` | Write the user-facing reply |

### 6.2 Repository mode — 6 distinct LLM roles

**Four networked:** `explore-agent`, `plan-agent`, `edit-agent`, `integration-agent`.
**Two outside:** `title-generator`, `response-generator`.

### 6.3 Chat mode — 1 LLM role

`chat-agent`. Retrieval is deterministic code, not an agent.

### 6.4 What is *not* an agent

Stated explicitly because conflating these is the usual way agent counts get inflated:

- **The router.** A deterministic `if`-chain over network state. Not a model call. This is a deliberate choice: a model-chosen router with a 4B model produced non-termination.
- **The Taste Engine's seven retrieval functions.** Plain functions (§7.6), consumed at prompt-build time.
- **The Asset Scout.** Deterministic HTTP against image APIs.
- **The cliché detector.** Seven regex heuristics.
- **Verification.** `tsc` plus `curl` against each route.
- **Document retrieval.** BM25.

**Honest total: 16 distinct LLM roles across three modes, of which 9 are networked and router-selected.** The system is genuinely multi-agent in website and repo mode, and single-agent in chat mode.

### 6.5 Why a deterministic router

Measured on `llama3.1:8b` during development: with a model-chosen router the network failed to terminate, and with a planning agent speaking first the coder wrote **0 files** instead of 6 — the plan in the conversation caused it to answer in prose rather than call tools. Hence `ENABLE_PLAN_PASS`, documented in-code as *"helps strong models and actively harms small ones."*

This is a transferable finding: **agent-selection-by-model is a capability-gated feature.** Below some threshold, deterministic routing is not a simplification but a requirement.

---

## 7. The Taste Engine

Full design document: [`docs/taste-engine.md`](taste-engine.md). Summarised here with the parts relevant to the research argument.

### 7.1 Motivation

Generated sites were single-page, visually generic, and indistinguishable across prompts. The hypothesis: design judgement can be *externalised* into a deterministic library rather than hoped for from model weights.

### 7.2 Structure (1,705 lines across 10 modules)

| Module | Lines | Role |
|---|---|---|
| `style-library.ts` | 357 | Seven styles; nine global anti-patterns |
| `asset-scout.ts` | 265 | Real photography resolution |
| `types.ts` | 140 | `StyleDefinition`, `TasteInput`, `DesignDirection`, `DesignSystem` |
| `resolve.ts` | 124 | Deterministic blend → `DesignDirection` |
| `anti-cliche.ts` | 114 | Seven regex cliché detectors |
| `design-system.ts` | 85 | `DesignDirection` → concrete tokens |
| `prompt-compose.ts` | 81 | Brief composition under a char budget |
| `industry-guidance.ts` | 71 | Typical pages and tone per industry |
| `retrieval.ts` | 55 | Seven query functions |
| `typography-pairings.ts` | 50 | Font pairings per style |

### 7.3 The type pipeline

```
TasteInput         (what the user chose: style keys, blend weights, 4 sliders, free text, industry, audience)
    ↓  resolveDesignDirection()   — pure, total, cannot fail
DesignDirection    (narrative, typography, palette, layout, shape, imagery, motion,
                    signatureComponents, motionSpec, antiPatterns)
    ↓  buildDesignSystem()
DesignSystem       (type scale, spacing scale, radius, shadow, button/card/input recipes,
                    image aspects, animation constants)
    ↓  composeDesignBrief()
Design Brief       (≤3,200 characters of prompt text)
```

Four sliders — `boldness`, `minimalism`, `experimentation`, `motion` (0–100) — modulate the blend.

**Key property: the deterministic path always succeeds.** The optional `taste-agent` LLM refinement sits *on top* and is gated by `ENABLE_TASTE_ENGINE`; when it fails, `onFallback` logs a reason and the deterministic direction is used unchanged. Design quality therefore has no single point of failure.

**Caching:** the resolved direction is persisted on `Project.designDirection`, keyed by `Project.designDirectionHash` (a non-cryptographic hash of `TasteInput`). A follow-up message inherits the same visual language for free. An *edited* taste profile changes the hash, which re-triggers the design and visual-critique passes without forcing a replan or rescaffold. This is a deliberately narrow invalidation: the user changed how it should look, not what it should contain.

### 7.4 The central design finding (C2)

Every `StyleDefinition` field except two describes *how a result should feel*. Such a brief can be followed to the letter and still yield a heading, three cards and a footer — because "layered depth and purposeful motion" is a description of an outcome, not an instruction.

Two fields were added to fix this:

```ts
/** Named, buildable patterns this style is made of. */
signatureComponents?: string[];

/** Motion constants, when the style has opinions precise enough to name. */
motionSpec?: { easing: string; duration: string; trigger: string };
```

The default style's `signatureComponents` (seven entries, e.g. *"spotlight card whose border lights up radially following the cursor, driven by CSS variables set on mouse move"*) are rendered into the brief under a heading that is the **only part of the brief saying what to build rather than how the result should feel**:

> `Build these where the content suits them (not all of them, every time):`

Carried through from the **dominant style only, not blended** — blending two styles' component vocabularies yields a page doing both and committing to neither (a marquee from one, an editorial pull-quote from the other). The secondary style still influences tone, type and layout.

### 7.5 The default style

`DEFAULT_STYLE_KEY` was changed from `editorial` to `cinematic`. The in-code rationale:

> *"Was 'editorial', which is a fine aesthetic and the wrong default: it asks for restraint, and restraint plus a model with no further instruction produces a page nobody would look at twice."*

The `cinematic` style encodes a dark, motion-rich aesthetic: near-black `#030303`/zinc-950 surfaces (explicitly *not* pure black, which flattens depth), one accent hue used only as glow/gradient/border-light, bento grids, and `motionSpec: { easing: "cubic-bezier(0.16, 1, 0.3, 1)", duration: "300-600ms, springs for anything interactive", trigger: 'whileInView with viewport={{ once: true, margin: "-80px" }}' }`.

**A self-contradiction found and fixed.** `GLOBAL_ANTI_PATTERNS` forbade *"indigo/violet/purple gradient backgrounds or buttons"* while the default style's first example accent was *"indigo to violet"*. The brief instructed and forbade the same thing. The anti-pattern now targets the actual cliché:

> *"indigo/violet/purple as a flat gradient fill across a large surface or an entire button (as a soft glow, border light, or on one or two words it is fine)"*

**Generalisable lesson:** a prompt assembled from independently-authored fragments can contradict itself, and no individual fragment is wrong. Composed prompts need contradiction tests, not just per-fragment review.

### 7.6 Seven retrieval functions, one tool

`retrieval.ts` exposes eight query functions. Seven are consumed **directly at prompt-build time**; only `critique_design` is wrapped as an agent-callable tool, attached solely to `design-agent`.

Rationale: a router turn spent asking for text that can simply be handed to the agent is wasted — and with a 4B model, turns are the scarcest resource. The one exception is the one place where re-querying *mid-build* is genuinely informative: confirming a cliché flag actually cleared after an edit.

**This "inject, don't offer as a tool" principle recurs throughout the system** and is one of its more transferable design rules. §9 applies it inversely, and explains why.

### 7.7 Brief budget: a bug a cap test cannot catch

`DESIGN_BRIEF_CHAR_BUDGET` is 3,200 (raised from 2,600). The default brief is 3,140 characters.

At 2,600 the default brief came out **exactly 2,600 characters, hard-cut mid-word** (`- indigo/violet/pu…`). The existing test asserted `brief.length <= BUDGET` — which a truncated string satisfies. The test passed on broken output.

Three fixes: raise the budget; cut at a word boundary when the cap is genuinely hit (a brief ending `- indigo/violet/pu` reads as a corrupted prompt, and half an anti-pattern is worse than none); and assert the property that actually matters — `expect(brief.endsWith("…")).toBe(false)` for the default direction.

A second defect found at the same time: the `Layout:` line printed the grid sentence twice, because `layout.rules[0]` is usually `layoutTendency[0]`, which is also `layout.grid`. Budget was being spent repeating one sentence verbatim.

**Lesson for a paper:** bound-checking tests on generated prompts are insufficient. The invariant is *"nothing was silently lost"*, which a bound check cannot express.

### 7.8 Cliché detection

Seven regex heuristics over generated files, returning `ClicheFlag { code, description, severity, evidence }`:

`GRADIENT_PURPLE`, `EXCESSIVE_ROUNDED`, `REPEATED_THREE_COL_GRID`, `CENTERED_EVERYTHING`, `PLACEHOLDER_COPY`, `WEAK_HERO_HIERARCHY`, `SHADOW_EVERYWHERE`.

Used three ways: injected as prose into the design prompt; available to `design-agent` as `critiqueDesign`; and passed to the vision model as prior evidence, so the visual review starts from what static analysis already knows.

### 7.9 Asset Scout

Config-gated (`UNSPLASH_ACCESS_KEY`), never blocking. Resolves an LLM-written asset plan into real photography from Unsplash, Openverse or Picsum, downloads into the sandbox, and records an `assetManifest` on the Fragment with dimensions, alt text, licence and attribution. Attribution lines are propagated into the exported archive's README for CC BY / BY-SA licences. Falls back to a Picsum note keyed on seed words.

---

## 8. The Visual Critique Loop

### 8.1 Mechanism

Runs **outside** the agent network (zero cost to `AGENT_MAX_ITER`), 0–3 rounds (`VISUAL_CRITIQUE_ROUNDS`, default 2):

1. Resolve a vision-capable model, else skip.
2. Playwright screenshot of the live preview.
3. Run the seven cliché detectors over current files.
4. Send screenshot + Design Brief + cliché flags to the vision model, demanding strict JSON: `{ verdict: "ship" | "needs-work", issues: [{ description, fix, severity }] }`.
5. On `ship` or zero issues: done.
6. Otherwise instantiate `visual-refinement-agent` with the top five issues sorted by severity, bounded by `VISUAL_REFINEMENT_MAX_ITER` (default 6).
7. Re-run verification. **If the refinement broke the build, discard it and keep the previous files.**
8. Otherwise adopt and continue.

The system prompt demands spatial specificity — *"name the region (left third, cols 6-12, above the fold) and the exact change"* — and explicitly instructs judging against the brief, not generic taste: *"a Brutalist site with hard shadows is correct, not a bug."*

### 8.2 Total failure tolerance

Every failure mode returns the last-known-good files with a `skippedReason`, never an exception: `no-vision-model`, `screenshot-failed`, `vision-call-failed`, `refinement-error`, `refinement-broke-build`. The build proceeds exactly as if the loop never ran.

### 8.3 Two findings worth reporting

**(a) The loop was dead code in the default configuration.** `resolveVisionModel` tries `visionModel`, then `codingModel`, then `reasoningModel`, matching against a regex of vision-capable model families. With all three roles set to `pixe-qwen3:4b` (text-only), it returned `null` and **every build silently skipped the entire loop** while logging a single line. Fixed by configuring `VISION_MODEL=qwen2.5vl:7b` (already installed locally).

This is a **silent-degradation** failure: a feature fully implemented and tested, correctly logging its own skip, that nonetheless never ran. It was found only by reading the resolution order against the actual configuration.

**(b) Strict verdict parsing discarded usable critiques.** On the first real call, `qwen2.5vl:7b` returned `{"verdict": "cat", "issues": []}` — it had described the image correctly and ignored the enum. `parseCritique` required exactly `ship`/`needs-work` and returned `null` otherwise, which the loop treats as "skip this round". A 7B model does this often, so the loop would have stayed mostly inert *even with vision working*.

The verdict is now **derived** when not stated usably: issues present ⇒ `needs-work`, none ⇒ `ship`. The issue list is what the refinement step actually consumes, and it carries the same information. Crucially, `null` is still returned when *neither* is usable — an empty `{}` must not read as approval. Seven tests cover this, including `expect(parseCritique({ verdict: "cat", issues: [] })).toBeNull()`.

**Generalisable lesson:** schema-strict parsing of small-model output converts a recoverable partial success into a total loss. Prefer deriving the strict field from the informative one, while preserving the distinction between "no answer" and "approval".

### 8.4 Provenance (C3)

Originally the screenshot, verdict and issues were all discarded; only an activity line survived (`"Applying visual fixes — 3 issue(s)"`). This made the pipeline's most tuning-sensitive stage unauditable.

The `CritiqueRound` model now records per round: screenshot filename, verdict, issues JSON, and outcome (`approved` / `applied` / `reverted` / `failed`). Design decisions:

- **Screenshots on disk** (`.critiques/`), not base64 in SQLite — full-page PNGs would add megabytes per build for data only ever read back as an image. Mirrors the existing `.uploads/` pattern.
- **Recorded before refinement is attempted**, so evidence survives a refinement step that throws.
- **Unusable vision responses are still recorded** with verdict `unreadable` — the screenshot alone is most of what diagnosing a failed call requires.
- **Previous rounds are cleared at review start** — the informative comparison is between rounds of one review, not across a project's lifetime.
- **Serving route checks ownership, not merely authentication.** A signed-in user who guessed a filename could otherwise view another account's unpublished site.

A leak found while probing this: the screenshot file is written before the row, so a failed insert orphaned a PNG that nothing referenced and nothing would clean up (`clearCritiqueRounds` only deletes files named by a row). The insert failure path now removes the file.

---

## 9. Component Memory

### 9.1 Motivation (C4)

The Taste Engine says *what* to build; nothing recorded *what was built last time it was asked*. Every project re-derived the same handful of patterns from the same brief with variable results. **Quality did not accumulate.**

### 9.2 Harvest

After a build whose verification passed, components under `app/components/*.tsx` are harvested. Exclusions and their reasons:

- `app/page.tsx` — a whole page, not a component
- `components/ui/` — unmodified shadcn, already in every workspace; would be noise
- <200 or >8,000 characters — too small to matter, too large to paste back
- No capitalised export — a helper, not a component

Each is classified into one of twelve kinds (`hero`, `bento`, `spotlight`, `marquee`, `counter`, `faq`, `nav`, `footer`, `pricing`, `testimonial`, `cta`, `other`) by ordered regex signals. **Order is load-bearing**: nearly every component contains a heading, so a `hero` signal checked early would swallow most other kinds. Deduplicated by SHA-1 of source, under `@@unique([userId, sourceHash])`.

**The quality gate is verification passing** (`!isError` ⇒ the agent finished, wrote files, and every route returned 200). Harvesting from failed builds would fill the memory with components that do not compile and then offer them to the next build as a good starting point.

### 9.3 Retrieval

Lexical, weighted by field:

| Match | Weight |
|---|---|
| `kind` exact | +10 |
| `name` substring | +6 |
| `summary` substring | +2 |
| `source` substring | +1 |
| per reuse (capped at 3) | +0.5 |
| user-pinned | +5 |

Name and kind dominate so that a query for "marquee" finds the component *called* Marquee, not every file mentioning the word in a comment. Zero score ⇒ not returned, so pinning can never surface a component for a query it does not match at all.

### 9.4 A deliberate inversion of the §7.6 principle

The Taste Engine *injects* rather than offering tools. Component memory does the opposite: `findSavedComponent` is a real agent-callable tool. The reason is token economics — component source is large and most of it would be irrelevant to any given build, so injecting the whole corpus is infeasible while injecting a catalogue without source is useless.

But the §7.6 concern is honoured in a different form: **the tool is attached only when the memory is non-empty.** A `findSavedComponent` that can only ever answer "nothing found" is worse than absent, because with a small model it burns a router turn to learn nothing. The prompt section is generated to match, listing actual inventory by kind.

### 9.5 Curation

An append-only memory degrades: one mediocre component that happened to verify is offered to every later build as a good starting point. The gallery (`/components`) supports filtering by kind, viewing source on demand, pinning and deleting.

**Pinning is not cosmetic** — the +5 weight outranks the usage nudge, so a pinned component is what the next build is actually handed. Both mutations scope by `userId` in the same statement as the write, leaving no check-then-write window.

---

## 10. Document RAG without embeddings

### 10.1 Constraint

The requirement was explicit: document chat with **no OpenAI API key**, agentic, with context management. This forced a design that is interesting precisely because of the constraint.

### 10.2 Implementation (578 lines)

- **Extraction:** `unpdf` (PDF, per-page), `mammoth` (DOCX), plain text.
- **Chunking:** 1,100 characters with 180-character overlap, *structure-aware* — heading detection, table-row detection, splitting on headings, section-boundary flushes.
- **Scoring:** BM25 with standard constants `k1 = 1.5`, `b = 0.75`. Headings are indexed twice, boosting sections whose title matches.
- **Context budget:** 12,000 characters of selected passages.

### 10.3 Behaviours that required specific work

**Multi-question messages.** `splitQuestions()` decomposes a message containing several questions; each is retrieved for independently and the results merged. This was a direct user requirement — answering a batch of questions at once without hallucinating.

**Overview questions.** `isOverviewQuestion()` uses a *residue test*: strip known meta-terms ("summarise", "brief", "topics", "what is in") and see whether any content terms remain. If not, the question is about the document as a whole, and `openingPassages()` / `spreadPassages()` return a spread across the document rather than a lexical match.

**Never-unused guarantee.** "breif me the topics" originally retrieved **zero** passages — every term was a stop word or a typo — and the model then correctly reported that no document had been provided, which reads as the upload having failed. A spread fallback now guarantees an attached document is never unused.

**Correct passage labelling.** A chunk buffer can span a section boundary, so the heading at flush time is not necessarily the heading the passage came from. `bufferHeading` is tracked separately from `heading`, and a section boundary always flushes.

### 10.4 Why this is worth reporting

The system demonstrates that **structure-aware lexical retrieval with explicit question decomposition is sufficient** for single-document Q&A at zero marginal cost. The failure modes that needed fixing were not ranking-quality problems — they were *coverage* problems (zero results, wrong labels, multi-question collapse) that embeddings would not have solved either.

---

## 11. Execution substrate: the sandbox

### 11.1 Two providers

`SANDBOX_PROVIDER` selects `e2b` (cloud container, needs `E2B_API_KEY`) or `local` (a Next.js workspace on the developer's machine, commands routed through Git Bash so the Linux-style commands agents emit work on Windows). Both expose one minimal interface:

```ts
interface PixeSandbox {
  sandboxId: string;
  internalPort: number;
  setTimeout(ms: number): Promise<void> | void;
  getHost(port: number): string;
  files: { write; writeBinary; read };
  commands: { run };
}
```

Agents are written against `/home/user`; the local provider remaps that path onto the real workspace.

### 11.2 Per-project workspaces

Originally one workspace at `.local-sandbox/app` on one port. Every build reset it, so two website projects could not be previewed simultaneously and opening a second project silently took the first one's preview away.

Now `.local-sandbox/projects/<slug>/`, each with its own directory, port and dev-server log. `node_modules` is a **junction to the template's**, so a workspace costs kilobytes rather than hundreds of megabytes.

**Port stability is a correctness requirement, not a convenience.** The preview URL is persisted on the project row, so a port that moved would leave saved URLs pointing at nothing — or, worse, at *another project's site*. Ports are therefore assigned once and persisted in `.local-sandbox/ports.json`.

**A bug found during this refactor:** the registry was keyed by raw project id while the directory used the sanitised slug. Two ids sanitising to the same directory would share one workspace while each ran its own dev server on its own port — two `next dev` processes writing the same `.next` directory. Both now key on the slug, making port and directory agree by construction.

### 11.3 A fix that created the opposite problem

Per-project workspaces meant N projects ⇒ N `next dev` processes, each a Node process holding a Turbopack build. `MAX_LIVE_PREVIEWS` (default 3) caps this with LRU reaping, which never reaps a workspace that is mid-build — a server reaped during a build would fail that build's route checks for reasons nothing in its logs would explain.

The "is this project building?" probe is **injected** (`setBuildActivityProbe`) rather than imported, because `run-context` knows nothing about sandboxes and having the sandbox import it would be circular.

### 11.4 Self-healing

Three mechanisms, each added after a specific failure:

- **`healStylesheetPackages`** — ensures every package `globals.css` imports, plus a `REQUIRED_PACKAGES` list (`framer-motion`, `tailwind-merge`, `clsx`, `lucide-react`), is installed; restores from the template otherwise. Telling an agent to animate with a library the sandbox cannot resolve produces a site that fails to compile, with no signal that the *instruction* was the problem.
- **`healSharedLib`** — restores `lib/utils.ts` (the `cn()` helper every shadcn component imports). The template had **no `lib/` directory at all**; only the live workspace had one, left over from an earlier scaffold, so a fresh checkout would break on the first component using a button.
- **`resetAppDir`** — overwrites the template's files **in place** and deletes only what the last run generated on top. See §16, F1.

### 11.5 Cancellation and resume

Cooperative cancellation (`requestCancel` / `isCancelled`), checked in the router so a stop takes effect at a turn boundary. Resume reconstructs from persisted state and writes carried files back to disk *before* seeding, because a comment formerly claimed the sandbox was persistent while `resetAppDir` had in fact wiped it — producing phantom files the agent believed existed.

---

## 12. Repository mode and integration validation

### 12.1 Workspace

A persistent clone per project. `resolveInRepo` refuses paths escaping the repository root. Baseline measurement (`ensureBaseline`, `readBaseline`) records pre-existing check failures so the agent is not blamed for lint errors that were already there — a failure mode observed in practice.

### 12.2 Integration checks — the distinctive contribution

`runIntegrationChecks` exists because **a run can finish green and still leave a branch nobody can merge.** The checks, in order:

1. **Half-finished operations** — `.git/MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`. Checked first because everything below would be misleading.
2. **Unmerged index entries** — a conflict never resolved.
3. **Conflict markers in file contents** — scanning text files by extension with a size bound (a minified bundle is not worth scanning).
4. **Mergeability against the base branch**, via `git merge-tree --write-tree --name-only <ours> FETCH_HEAD`. Exit 1 means conflicts; the output is parsed as tree oid, then conflicted paths, then a blank line before git's commentary. Work is committed first, since `merge-tree` compares commits.
5. **Repo's own checks** — `detectCheckCommands` discovers lint/test/build scripts; `runCheckCommands` runs them; results are diffed against the baseline.

`mergeUntested` is reported honestly when the base branch could not be fetched, rather than implying a clean merge.

**This is the part of the system with the clearest practical value.** "The tests pass" and "this branch can be merged" are different claims, and agentic coding tools routinely verify only the first.

### 12.3 Branch publishing

`pushBranch` uses `GIT_ASKPASS` so the token never appears in `argv` (visible in process listings) and is never persisted to `.git/config`. Never pushes to the base branch; never force-pushes.

A two-round bug worth recording: `git branch <name>` failing with "already exists" was treated as an error, causing the agent to loop. The first fix counted it as satisfied but contained an early return that skipped the push — so the branch existed locally and was never published. The correct handling treats "already exists" as the desired post-condition and continues.

---

## 13. Model abstraction and provider portability

### 13.1 Providers

Six: `ollama`, `openrouter`, `openai`, `foundry` (Microsoft Foundry Local), `anthropic` (native adapter), `custom` (any OpenAI-compatible endpoint). Each carries label, description, locality, key requirement, default base URL, a hint, curated tool-calling-capable model ids, and per-role defaults.

### 13.2 Three model roles

`reasoningModel`, `codingModel`, `utilityModel`, plus an optional `visionModel`. Resolution order: stored Settings row → environment → provider defaults.

**A subtle correctness guard:** environment overrides are only consulted when the selected provider *matches* the provider the environment was configured for. Otherwise an Ollama model id like `qwen3:4b` would be sent to OpenRouter, which requires ids like `qwen/qwen-2.5-coder-32b-instruct`.

### 13.3 Key pooling and failover

Newline-separated key pools with per-rejection-type cooldowns. `pickKey` returns the first non-resting key; if all are resting one is still returned, so the caller gets a real provider error rather than a confusing empty key. `PROVIDER_MIN_INTERVAL_MS` and `PROVIDER_MAX_RETRIES` govern pacing.

### 13.4 Two hard-won constraints

**OpenAI strict function calling.** Every property in a tool schema must appear in `required`. Zod `.optional()` therefore breaks strict mode while `.nullable()` works. `src/lib/tool-schema.ts` provides `toolParams()`, which **throws at construction time** on an optional field — converting a runtime provider rejection into a development-time error.

**agent-kit's strictness default**, determined by reading its compiled source: `strict: typeof t.strict !== "undefined" ? t.strict : Boolean(t.parameters)`. Any tool with parameters is strict by default.

### 13.5 Token budget

`MAX_TOKENS_CAP` = `AGENT_MAX_TOKENS` (default 8192). Previously 3000, which silently forced a compact prompt variant and was a direct cause of sites looking "basic" — a configuration value, set during earlier debugging, that had become a quality ceiling.

---

## 14. Deployment and export

### 14.1 Archive

`buildProjectArchive` produces a standalone, installable project: the starter project, every file written for the project, everything under `app/` when the workspace holds it (catching files made via the terminal tool rather than the write tool), referenced public assets, a `package.json` with `missingDependencies()` added (packages the code imports that no written file declares — installed by the agent via terminal), and a generated README carrying photo attribution.

`.env*` files are excluded by pattern at the walk level.

### 14.2 Vercel deployment

`collectProjectFiles` was split out of `buildProjectArchive` so a deploy and a download are assembled by **one code path** — otherwise divergence surfaces as "the download works but the deployed site is broken".

Upload is by SHA-1 content digest to `/v2/files` (200 stored, 409 already-present, both fine), then `POST /v13/deployments` with `projectSettings: { framework: "nextjs" }`. Sequential on purpose: a generated site is tens of files and firing them concurrently is the reliable way to be rate-limited.

**Vercel only, deliberately.** Vercel's API accepts a source tree and runs the Next.js build. Netlify's zip endpoint expects an already-built static site; deploying Next.js there means connecting a Git repository and letting Netlify build, which is a different feature. This is a documented scope decision, not an omission.

`shouldUpload()` is exported and tested separately with four tests, because publishing a `.env` to a public URL is the one mistake here that deleting the deployment afterwards does not undo.

Deployment requires explicit confirmation through a dialog stating that the site becomes publicly reachable.

---

## 15. Security posture

| Concern | Mitigation |
|---|---|
| Path traversal (sandbox) | `resolveLocalPath` resolves then verifies containment; `path.join` collapses `..`, so `/home/user/../../../etc/passwd` escaped before this existed |
| Path traversal (repo) | `resolveInRepo`, same pattern |
| Path traversal (workspace slug) | `workspaceSlug` strips every character outside `[A-Za-z0-9_-]` |
| SSRF | `net-guard.ts` resolves DNS and rejects private ranges: `0/8`, `10/8`, `127/8`, `169.254/16` (incl. cloud metadata), `172.16–31`, `192.168/16`, `100.64–127` (CGNAT), `≥224` (multicast/reserved), plus IPv6. Applied to the web-page connector and the provider test probe |
| Token exposure | `githubToken`/`vercelToken` never returned to the client — the settings query reports only *whether* one is set. Git tokens passed via `GIT_ASKPASS`, never `argv`, never persisted |
| Cross-tenant data access | Critique screenshots check project *ownership*, not just authentication. Component mutations scope by `userId` in the write statement itself |
| Secret leakage in exports | `.env*` excluded from archives and from deploy uploads (separately tested) |
| Third-party tool surface | 21st.dev's MCP server exposes 30+ tools, mostly account management for the key owner (`delete_component`, `delete_theme`, `edit_profile`, `submit_component`). Attaching the whole server would let an autonomous agent delete the key owner's published content. Exactly three read-only tools are hand-wrapped; everything else is unreachable |
| Prompt size | `MAX_PROMPT_CHARS` = 60,000, shared by composer validation and the storing procedure so they cannot drift |

The 21st.dev decision deserves emphasis in a paper: **MCP server attachment is a privilege-granting operation, and "attach the server" is not equivalent to "give the agent search."** This is a concrete, generalisable finding about agent tool-surface hygiene.

---

## 16. Empirical findings: a failure taxonomy

The most transferable contribution. Each entry was reproduced, diagnosed and fixed. Several are architectural and would not surface against frontier models.

### Class A — State and lifecycle

**F1. Deleting a watched file wedges the dev server permanently.**
`resetAppDir` deleted `app/layout.tsx` while a Next.js dev server watched it. The App Router found no root, fell back to the pages-router error page, and returned **500 for every request on every subsequent build**, long after the file was restored. Fix: overwrite template files *in place*, delete only what the last run generated, and health-check against the pristine template (any non-200 on an untouched template page means the server is wedged, not the code).

**F2. A comment asserted an invariant the code had removed.**
Resume seeded "carried files" believing the sandbox persistent; `resetAppDir` had wiped them. The agent then operated on files that did not exist. Fix: write carried files to disk before seeding. *Lesson: comments asserting invariants are untested claims.*

**F3. Two servers, one directory.** §11.2 — registry keyed by raw id, directory by slug.

**F4. Orphaned artefact on partial failure.** §8.4 — screenshot written, row insert failed, file unreferenced forever.

### Class B — Silent degradation (features that never ran)

**F5. The visual critique loop was inert in the default configuration.** §8.3(a).

**F6. A token cap became a quality ceiling.** §13.5 — `AGENT_MAX_TOKENS=3000` forced the compact prompt.

**F7. `messages` was silently ignored by agent-kit**, and an `@ts-expect-error` was suppressing the only signal that it would be. *Lesson: a suppression directive can hide the evidence that an API does not do what you assume.*

### Class C — Prompt and conversation construction

**F8. Every reply was one turn behind.**
agent-kit assembles requests as `prompt.concat(history)`. For an agent looping in a network that is correct — "history" means results so far. For a *conversation* it is backwards: passing the new message to `run()` and prior turns as state puts the previous assistant reply last, so the model answers the previous question. Observed concretely: "ireland maybe?" received a generic answer, and the *next* message was met with "Ireland's a great choice!".

Fix: `CONVERSATION_INPUT = ""` plus `conversationMessages()`, which puts the whole conversation — new message last — into state. `agentPrompt` only appends run input when non-empty, so an empty string yields the correct order. The two must be used together, which is why they live in one module.

**Methodological note, recorded for honesty:** an earlier two-turn test of this was a *bad test that passed on broken code* — with only two turns, the off-by-one was not observable. Conversation-ordering bugs require ≥3 turns to detect.

**F9. A composed prompt contradicted itself.** §7.5 — anti-pattern vs. default accent.

**F10. Budget exhaustion truncated the brief mid-word, and the cap test passed.** §7.7.

### Class D — Tool and schema contracts

**F11. OpenAI strict mode rejected every optional field.** §13.4. Fixed structurally: `toolParams()` throws at construction.

**F12. Strict enum parsing discarded usable small-model output.** §8.3(b).

**F13. "Already exists" treated as failure caused an agent loop** — and the first fix skipped the push. §12.3. *Lesson: idempotent operations need their success-on-repeat path tested, and a fix to a control-flow bug can introduce a second one.*

### Class E — Verification gaps

**F14. The correct thing failed and the broken thing worked.**
Agents sometimes dropped `import "./globals.css"` from the root layout, producing an unstyled site that compiled and returned 200 — invisible to `tsc` and HTTP checks. Repairing it then exposed the real bug: `tw-animate-css` was missing from `node_modules`, and **Turbopack panics rather than reporting a missing module**:

```
Vc<FileSystemPath>("").join("../../node_modules/tw-animate-css/...") leaves the filesystem root
```

So a site that *correctly* imported its stylesheet crashed, while one that forgot served happily as unstyled HTML. Fixed on three levels: repair the import on write *and* on restore from a fragment (a fragment predating the guard would otherwise faithfully reproduce an unstyled site); check the invariant in verification; and heal missing packages.

**F15. Pre-existing failures attributed to the agent.** §12.1 — baseline measurement.

### Class F — Methodological failures in the development process itself

Recorded because they are reproducible hazards of agent-assisted development, not incidental:

- **Batch-save scripts that discard earlier successful work.** Patch scripts calling `save()` only at the end meant a later failing edit silently discarded all earlier successful ones. This occurred approximately four times before the practice changed to saving immediately within each edit.
- **Shell heredocs mangling escape sequences**, corrupting `\n` and backslashes in patch content.
- **Stale `tsconfig.tsbuildinfo` hiding a real type error.**
- **A test asserting the wrong expectation.** A `component-memory` test asserted `null` for `const Nav = () => {}; export default Nav;` — a legitimate component pattern. The code was right; the test was wrong.
- **An invalid probe misdiagnosed as a code bug.** A critique-store probe failed because Vitest does not load `.env`, so `DATABASE_URL` was unset. The code was correct and its error-swallowing was working as designed. *Fixing the probe revealed the genuine orphan-file leak (F4) as a side effect.*

### Cross-cutting conclusions

1. **Weak models expose architectural faults that strong models mask.** F8 (ordering), F6 (budget), §6.5 (router non-termination) are not capability problems. A capable model compensates; a 4B model does not, making it an unusually effective test instrument.
2. **Silent degradation is the dominant failure class in agent pipelines.** F5, F6, F7, F14 all involve a system reporting success while a feature did not run. Pipelines with "never fail the build" error handling — which is correct for robustness — need explicit *did-this-actually-run* observability, or the robustness hides the outage.
3. **Tests on generated artefacts must assert absence of silent loss, not just bounds.** F10.
4. **Robustness and auditability are different properties.** The critique loop was maximally robust (every failure returns last-known-good) and completely unauditable, which is why it ran inert and nobody noticed.

---

## 17. Evaluation status — what is and is not measured

**This section must not be softened in a paper. The system has no quantitative evaluation.**

### Verified

| Property | Method | Result |
|---|---|---|
| Type correctness | `tsc --noEmit` | Clean |
| Unit/logic correctness | Vitest, 14 files | 94 / 94 passing |
| Lint | ESLint (`next lint`) | Clean on changed files |
| Compilation of all routes | `next build` | "Compiled successfully" + type validation passed |
| Application boots and serves | HTTP probe | `GET /` → 200 |
| Vision model reachable and functional | Direct API call with a real PNG | 200, correct image description |
| Critique store round-trip | Integration probe | record → file on disk with name matching serving-route guard → outcome update → clear removes row *and* file |
| Per-project port allocation | Runtime probe | Distinct ports, stable across calls, traversal stripped |
| Secret exclusion from deploys | 4 unit tests | `.env`, `.env.local`, nested variants all excluded |
| Access control on screenshots | HTTP probe | Unauthenticated → 401 |

### Not verified

- **No output-quality measurement whatsoever.** No human evaluation, no rubric, no A/B comparison, no measurement of whether the Taste Engine improves generated sites.
- **No ablation.** The contribution of the Design Brief, the design pass, the critique loop and component memory is individually unknown.
- **No end-to-end generation run has been observed in this configuration.** Component harvest and the critique loop are verified by unit test and data-path probe, not by a completed build.
- **No baseline comparison** against the same model unaided, or against v0 / Lovable / Bolt.
- **No latency, token-cost or success-rate statistics.**
- **No multi-user or concurrency testing.**
- **UI rendering of the gallery and critique panel is unverified** — both sit behind authentication.
- **`next build` does not complete**, failing at prerendering `/_not-found` because `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is commented out (Clerk runs keyless in development). Pre-existing and unrelated to the architecture, but it means no production build has been produced.

### What a credible evaluation would require

1. **A prompt corpus** — 30–50 site briefs across industries, held fixed.
2. **Ablation conditions** — `{no brief, brief without signatureComponents, full brief} × {no critique, critique} × {no memory, memory}`.
3. **Objective metrics** — build success rate, routes rendering, cliché-detector flag counts, Lighthouse accessibility/performance, distinct-layout rate across prompts.
4. **Human evaluation** — blind pairwise preference, several raters, inter-rater agreement reported.
5. **Model-tier comparison** — the same corpus on `pixe-qwen3:4b` vs. a frontier model, to quantify how much of the gap the architecture closes. **This is the experiment that would answer the paper's actual research question.**

---

## 18. Limitations

1. **Model ceiling dominates.** On `pixe-qwen3:4b`, structure and palette land; sophisticated interactions do not. No amount of brief precision fixes this.
2. **Durability is simulated.** `step.run` is a pass-through stub; a crashed run is lost (§4.2).
3. **SQLite, single-node.** Fine for a local tool, not for multi-tenant deployment.
4. **Local sandboxes are not isolated.** The "local" provider runs agent-authored code as the developer's user. Path traversal is guarded; arbitrary code execution is not sandboxed. E2B exists for this and is the correct choice for untrusted input.
5. **Cliché detection is regex-based** — shallow, and trivially circumvented.
6. **Component classification is heuristic**, with order-dependent regex signals.
7. **Retrieval is lexical.** Robust and free, but synonym-blind: a query for "testimonial" will not find a component named `CustomerQuotes`.
8. **Three preview servers maximum**, and each `.next` directory is substantial.
9. **Vercel only** for deployment (§14.2).
10. **Windows-coupled local sandbox** — `PIXE_BASH` defaults to a Git Bash path; `netstat` parsing is platform-branched but primarily exercised on Windows.
11. **The README is still the `create-next-app` default**, which is a real documentation gap for a submitted project.
12. **An untracked `_tmp_latest.mts`** in the repository root contains a hardcoded database path and a Clerk user id, and is not gitignored.

---

## 19. Future work

**Highest value for the research question:** the ablation study in §17. Everything else is engineering.

- **Accessibility/performance critique loop.** Playwright is already present; axe-core plus Lighthouse would feed mechanical, non-aesthetic findings through the same refinement step. Works regardless of model capability because the findings are objective. Would support a much stronger claim than "looks good".
- **Run checkpoints and revert.** Snapshot the workspace per run, show a per-run diff, revert in one click. Makes iteration safe.
- **Real Inngest runtime.** The `step.run` boundaries already exist; adopting the runtime would make runs genuinely durable.
- **Brand kit per project.** Upload a logo, extract a palette, seed `TasteInput`. The engine already accepts this shape.
- **Hybrid retrieval.** Lexical plus a small local embedding model, keeping the zero-API-cost constraint, to address §18.7.
- **Multi-model routing.** Local models for utility roles, a stronger model for the code agent only — a cost/quality tradeoff the three-role abstraction already supports.
- **Learned component ranking.** `usedCount` and `pinned` are the beginnings of a feedback signal.

---

## 20. Appendices

### 20.1 Data model (9 Prisma models, SQLite)

| Model | Purpose | Notable fields |
|---|---|---|
| `Project` | A workspace in one of three modes | `mode`, `repoUrl`, `baseBranch`, `liveFiles`, `liveProgress`, `liveSandboxUrl`, `tasteInput`, `designDirection`, `designDirectionHash` |
| `Message` | Conversation turn | `role` (USER/ASSISTANT), `type` (RESULT/ERROR) |
| `Fragment` | Result of one run | `files` (JSON), `diff`, `branch`, `commitSha`, `sandboxUrl`, `assetManifest`, `checksPassed`, `checksOutput` |
| `ActivityEvent` | Live progress trace | `phase`, `label`, `detail`, indexed `[projectId, createdAt]` |
| `Document` | Uploaded document for RAG | `kind`, `chars`, `text`, `chunks` (JSON) |
| `SavedComponent` | Component memory | `kind`, `summary`, `source`, `styleKey`, `deps`, `sourceHash`, `pinned`, `usedCount`; `@@unique([userId, sourceHash])` |
| `CritiqueRound` | Visual review provenance | `round`, `screenshot`, `verdict`, `issues` (JSON), `outcome` |
| `Settings` | Per-user provider config | `provider`, `baseUrl`, `apiKeys`, three model roles, `visionModel`, `githubToken`, `vercelToken` |
| `Usage` | Rate limiting | `points`, `expire` |

SQLite has no native enums; all enumerations are strings with documented valid values.

### 20.2 Configuration surface

| Variable | Default | Effect |
|---|---|---|
| `MODEL_PROVIDER` | `ollama` | Provider selection |
| `REASONING_MODEL` / `CODING_MODEL` / `UTILITY_MODEL` | per provider | Role models |
| `VISION_MODEL` | *(auto-detect)* | **Must name a vision model or the critique loop never runs** (§8.3a) |
| `AGENT_MAX_ITER` | 40 | Network turn budget |
| `AGENT_MAX_TOKENS` | 8192 | Per-call token cap (§13.5) |
| `ENABLE_PLAN_PASS` | `true` | Planning agent — **disable for small models** (§6.5) |
| `ENABLE_DESIGN_PASS` | `true` | Design agent; roughly doubles LLM calls |
| `ENABLE_TASTE_ENGINE` | `true` | Optional LLM refinement only; deterministic path always runs |
| `ENABLE_VISUAL_CRITIQUE` | `true` | Critique loop |
| `VISUAL_CRITIQUE_ROUNDS` | 2 | Clamped 0–3 |
| `VISUAL_REFINEMENT_MAX_ITER` | 6 | Per-round refinement budget |
| `SANDBOX_PROVIDER` | `e2b` | `e2b` or `local` |
| `SANDBOX_PORT` | 3100 | Preview port base |
| `MAX_LIVE_PREVIEWS` | 3 | Concurrent dev servers (§11.3) |
| `PIXE_BASH` | Git Bash path | Shell for local sandbox |
| `UNSPLASH_ACCESS_KEY` | — | Enables Asset Scout |
| `MAX_SCOUTED_ASSETS` | — | Asset cap |
| `TWENTYFIRST_API_KEY` | — | Enables 21st.dev component search |
| `GITHUB_TOKEN` / `VERCEL_TOKEN` | — | Env fallbacks for per-user tokens |
| `PROVIDER_MIN_INTERVAL_MS` / `PROVIDER_MAX_RETRIES` | — | Request pacing |

### 20.3 Key module map

```
src/agent/
  run-website-task.ts        5 networked agents + 4 outside; the main pipeline
  run-task.ts                4 networked agents + 2 outside; repo mode
  run-chat-task.ts           1 agent + document retrieval
  taste-agent.ts             Optional LLM refinement of the Design Direction
  taste-prompt.ts            Taste prompt construction
  taste-tools.ts             critiqueDesign — the one taste function as a tool
  visual-critique-loop.ts    Screenshot → critique → refine → verify → rollback
  asset-scout.ts             Real photography resolution
  component-source.ts        21st.dev (3 hand-wrapped tools) + Componentry
  component-memory-tools.ts  findSavedComponent, attached only when non-empty

src/lib/
  taste/                     The Taste Engine (10 modules, 1,705 lines)
  visual-critique/           screenshot.ts (Playwright), vision-client.ts
  documents.ts               BM25 RAG, 578 lines
  component-memory.ts        Harvest, classify, score, retrieve
  critique-store.ts          Round persistence, screenshots on disk
  project-archive.ts         collectProjectFiles + zip
  deploy.ts                  Vercel deployment
  routes.ts                  Static routes from files (route groups, dynamic segments)
  conversation.ts            CONVERSATION_INPUT + ordering fix (F8)
  tool-schema.ts             toolParams() — throws on optional fields (F11)
  file-content.ts            Write-time guards, stylesheet-import repair
  spec-detect.ts             Prescriptive-spec detection
  net-guard.ts               SSRF guard
  model.ts / providers.ts / key-pool.ts   Provider abstraction, pooling, failover
  limits.ts                  MAX_PROMPT_CHARS = 60,000

src/inngest/
  sandbox.ts                 Per-project workspaces, ports, self-healing (858 lines)
  repo-workspace.ts          Clone, diff, integration checks, push (857 lines)
```

### 20.4 Test coverage (94 tests, 14 files)

| File | Tests | Covers |
|---|---|---|
| `component-memory.test.ts` | 15 | Export detection, classification order, dep extraction, scoring, pinning precedence |
| `taste/anti-cliche.test.ts` | 9 | Seven cliché detectors |
| `spec-detect.test.ts` | 9 | Prescriptive-spec signals |
| `taste/resolve.test.ts` | 8 | Blend resolution, slider effects, anti-pattern union |
| `routes.test.ts` | 8 | Route groups, dynamic segments, ordering, labelling, path normalisation |
| `visual-critique/vision-client.test.ts` | 7 | Verdict derivation, empty-object rejection, severity defaults |
| `taste/prompt-compose.test.ts` | 6 | Budget, non-truncation, component naming, grid de-duplication |
| `taste/design-system.test.ts` | 6 | Token derivation |
| `taste/retrieval.test.ts` | 6 | The retrieval functions |
| `taste/style-library.test.ts` | 5 | Library invariants |
| `taste/asset-scout.test.ts` | 4 | Asset planning |
| `project-archive.test.ts` | 4 | `missingDependencies`, referenced public files |
| `deploy.test.ts` | 4 | Upload exclusions (`.env` at any depth) |
| `model.test.ts` | 3 | Model id parsing, vision capability |

**Coverage is concentrated on pure logic.** Agent behaviour, network routing and end-to-end generation are untested, which is the principal gap.

### 20.5 Suggested paper structure

| Paper section | Source |
|---|---|
| Abstract, Introduction | §1, §2 |
| Related Work | §3 |
| System Architecture | §4, §5, §6 |
| Externalising Design Knowledge | §7 (core contribution) |
| Mechanical and Perceptual Verification | §8, §12 |
| Memory and Accumulation | §9 |
| Cost-Constrained Retrieval | §10 |
| Engineering for Weak Models | §16 (strongest empirical content) |
| Evaluation | §17 — **must state the absence of quantitative evaluation plainly** |
| Limitations, Future Work | §18, §19 |
| Appendices | §20 |

**Recommended framing.** The honest and defensible claim is *architectural and empirical*, not performance-based:

> We present a multi-agent web-generation system that externalises design knowledge into a deterministic, inspectable library and verifies output both mechanically and perceptually, and we report a taxonomy of fifteen failure modes encountered running such a pipeline against a 4B-parameter local model — several of which are architectural faults that stronger models mask.

Claiming output-quality superiority is not currently supportable. The failure taxonomy (§16) is publishable material on its own, and the ablation study (§17) is the experiment that would upgrade the rest.

---

## Document provenance

Compiled by reading the codebase directly: `package.json`, `prisma/schema.prisma`, all agent modules, the Taste Engine, sandbox and repo-workspace implementations, the full configuration surface, and the test suite. Line counts, test counts, model identifiers and configuration defaults were measured, not recalled. Design rationale is quoted from or paraphrased from in-code comments, which in this codebase consistently record *why* rather than *what*.

Statements about unverified behaviour are marked as such throughout, and §17 is deliberately conservative.

See also: [`docs/taste-engine.md`](taste-engine.md) for the Taste Engine's own design document, including how to add a style, add industry guidance, tune a cliché heuristic, and the manual QA checklist.
