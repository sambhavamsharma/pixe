# The Taste Engine

## Why this exists

Pixe's website-generation agent used to rely on generic, duplicated prose spread
across four different prompts (`WEBSITE_BUILD_PROMPT`, `WEBSITE_BUILD_PROMPT_COMPACT`,
`WEBSITE_PLAN_PROMPT`, `WEBSITE_DESIGN_PROMPT` in `src/prompt-website.ts`), all
saying some version of "avoid purple gradients, avoid centered hero + three
cards." That guidance was the same for every project, so a law firm and a
streetwear brand got nudged toward the same generic "avoid AI look" advice
instead of genuinely different visual directions.

The Taste Engine replaces that scattered prose with **one computed, structured
Design Brief per project**, reasoned automatically from the prompt against a
curated style library - **there is no user-facing style picker**. Pixe decides
the visual direction itself, the way a creative director reads a brief rather
than handing the client a swatch book (an earlier version of this shipped
sliders and a style picker on the landing composer; it was removed on purpose
- see "Automatic by design" below). The chosen direction is then threaded into
the same agents through their
existing prompts, at zero extra cost in turns.

## Architecture

```
USER PROMPT (no style input - see "Automatic by design" below)
        |
        v
resolveDesignDirection(default)   <- pure, deterministic, always succeeds.
   (src/lib/taste/resolve.ts)        Resolves the library's default style
        |                            (editorial). This is the ENTIRE "taste
        |                            engine down" fallback - no network call
        |                            required - but it's a fallback, not the
        |                            normal path (see below).
        v
computeDesignDirection()          <- one-shot LLM call that CHOOSES the
 (src/agent/taste-agent.ts)          style(s) from the library based on the
        |                            prompt alone, then resolveDesignDirection
        |                            runs AGAIN against that choice - so the
        |                            structured trait data always comes from
        |                            the deterministic resolver, never the LLM
        |                            directly. Any failure (timeout/bad
        |                            JSON/error) discards the LLM output and
        v                            the step above's default stands instead.
buildDesignSystem()                <- pure. Turns the direction + 4 sliders
 (src/lib/taste/design-system.ts)     into concrete tokens (type scale,
        |                             spacing, radius, shadow, animation).
        v
composeDesignBrief()               <- pure. One capped-length text block.
 (src/lib/taste/prompt-compose.ts)
        |
        v
Injected into each agent's dynamic `system` prompt for free
 (src/agent/taste-prompt.ts, wired in src/agent/run-website-task.ts)
        |
        v
Website generation (planning -> scaffold -> code -> qa -> design)
        |
        v
detectCliches()                    <- pure, deterministic static analysis of
 (src/lib/taste/anti-cliche.ts)        the actual generated code. Feeds
        |                              designAgent/qaAgent's prompts and the
        v                              Visual Critique Loop below.
Visual Critique Loop (optional)    <- screenshot -> vision model -> targeted
 (src/agent/visual-critique-loop.ts)   refinement, 0-3 rounds. Runs OUTSIDE
                                       the agent network - zero extra turns.
        |
        v
FINAL WEBSITE
```

In parallel, the **Asset Scout** (`src/agent/asset-scout.ts`,
`src/lib/taste/asset-scout.ts`) resolves what real photography the project
needs and - if `UNSPLASH_ACCESS_KEY` is configured - searches, downloads, and
saves it into the sandbox's `public/assets/` directory, informed by the same
Design Direction (an "editorial + luxury architecture" brief searches for
"dramatic light, muted color, large negative space," not the literal words
"architecture studio").

**Key architectural fact**: everything above runs either as a pure function or
as a one-shot call *outside* `createNetwork`/`network.run()` - the same pattern
`fragmentTitleGenerator`/`responseGenerator` already used. This was deliberate:
`AGENT_MAX_ITER` is one shared turn budget across the whole pipeline, and every
new phase that competed for router turns would starve the existing
plan/scaffold/code/qa phases. Verified directly against `@inngest/agent-kit`'s
compiled source (not just its types) that:
- `Agent.Constructor.system` accepts a function of network state, so injecting
  the brief costs nothing extra.
- A standalone `agent.run({ state })` call synthesizes a real `NetworkRun`
  around the passed state, so the Visual Critique Loop's refinement step
  reuses the exact same tools (`createOrUpdateFilesTool`, `verifyAppTool`,
  etc.) with its own independent `maxIter`.

## Automatic by design

There is no style picker, slider, or "taste" dialog anywhere in the product
UI. This was a deliberate choice, made after an earlier version shipped
exactly that (a landing-composer style panel and a per-project taste editor)
and it was the wrong default: asking the user to pick a style before Pixe has
even tried is the opposite of what a creative director does, and a swiss/luxury/
etc. picker whose default (when untouched) always resolved to the same
"editorial" style meant most projects got no real variation at all - the LLM
was only ever refining that one default's cosmetics, never actually choosing
between styles based on the content of the request.

The fix was to make the choice itself the LLM's job: `TASTE_PROMPT` is handed
the full style library (keys, summaries, characteristics) and asked to infer
the industry/audience/personality from the prompt and pick the style(s) that
fit - a rugged outdoor brand should not resolve to the same style as a law
firm just because neither one specified one. See `computeDesignDirection` in
`src/agent/taste-agent.ts` for exactly how that choice feeds back into the
deterministic resolver.

`TasteInput.styleKeys`/`.blend` (`src/lib/taste/types.ts`) still exist and are
still honored end-to-end (`projects.create`'s optional `taste` input,
`projects.updateTaste`, `projects.getTaste`, `taste.listStyles` in
`src/modules/taste/server/procedures.ts`) - nothing was deleted from the data
model or the tRPC layer. They're just not wired to any UI control today,
reserved as a dormant power-user/API override rather than removed outright.
If you're re-adding a manual override, make it opt-in and secondary to the
automatic choice, not the default experience.

## How to add a new Style

Edit `src/lib/taste/style-library.ts` and add an entry to `STYLE_LIBRARY`. Every
field in `StyleDefinition` (`src/lib/taste/types.ts`) is required - a missing
one fails `style-library.test.ts` loudly rather than silently shipping a thin
style. Worked example, adding "Retro-Futurism":

```ts
retrofuturism: {
  key: "retrofuturism",
  label: "Retro-Futurism",
  summary: "1980s vision of the future: chrome, neon grids, optimistic tech.",
  characteristics: [
    "Neon gradients used deliberately, not as a generic default",
    "Chrome/metallic accents",
    "Grid-line horizons and vaporwave-adjacent geometry",
    // ...
  ],
  typography: { pairingHint: "a geometric display + a technical mono body", scaleHint: "..." },
  colorTendency: { approach: "dark base, neon accent pair (not just one)", exampleAccents: ["hot pink", "cyan"] },
  layoutTendency: ["...", "..."],
  shapeLanguage: ["low radius", "neon outline borders"],
  motionPhilosophy: "...",
  imageryDirection: "...",
  avoid: ["muted-corporate-palette", "serif-display-type"],
  goesWellWith: ["futuristic"],
},
```

Then run `npm run test`. `resolve.test.ts` and `retrieval.test.ts` will
automatically exercise the new style through blending and retrieval once it's
in the library - no other code changes needed for it to become selectable.

## How to add Industry Guidance

Edit `src/lib/taste/industry-guidance.ts` and add an entry to
`INDUSTRY_GUIDANCE`, keyed by the lowercase industry string. `get_industry_guidance`
already handles unrecognized industries gracefully (`null`, section omitted) -
you're only ever adding *more* coverage, never required to be exhaustive.

## How to tune or add an anti-cliché heuristic

Edit `src/lib/taste/anti-cliche.ts`. Each check is a regex/text-scan over the
concatenated `.tsx` source, returning a `ClicheFlag`. When adding one:
1. Add a fixture-based test pair to `anti-cliche.test.ts` - one fixture that
   should trigger it, one "clean" fixture that should not.
2. Keep the "clean fixture triggers nothing" test passing - a heuristic that's
   too aggressive will start flagging intentional design choices (e.g. a
   Brutalist site's hard shadows are correct, not a bug) and erode trust in the
   whole review.

## The 8 retrieval functions

`src/lib/taste/retrieval.ts` implements the spec's 8 "clean tool functions"
(`get_design_direction`, `get_style_references`, `get_typography_pairings`,
`get_color_palette`, `get_layout_patterns`, `get_anti_patterns`,
`get_industry_guidance`, `critique_design`) as plain, narrow, independently
testable TypeScript functions - not all 8 as agent-kit tools.

**Only `critique_design` is wired as a real tool** (`src/agent/taste-tools.ts`,
attached to `designAgent` only). The other 7 are consumed directly by the
pre-network taste computation to build the injected Design Brief for free. This
was a deliberate turn-budget tradeoff: wiring all 8 as tools on every agent
would mean spending scarce router turns asking for text that can just be
handed to the agent up front via its dynamic system prompt. Revisit this if
real usage shows an agent needs to query for *more* detail mid-build than the
injected brief provides.

## Config reference

| Setting | Where | Default | Behavior when absent/unset |
|---|---|---|---|
| `ENABLE_TASTE_ENGINE` | env | `true` | The deterministic style blend still runs (it always does); only the optional LLM refinement is skipped. |
| `ENABLE_VISUAL_CRITIQUE` | env | `true` | The whole screenshot/vision/refinement loop is skipped - zero Playwright launches, zero vision calls. |
| `VISUAL_CRITIQUE_ROUNDS` | env | `2` (clamped 0-3) | — |
| `VISUAL_REFINEMENT_MAX_ITER` | env | `6` | — |
| `Settings.visionModel` / `VISION_MODEL` env | Settings page / env | none | Auto-detects from `codingModel` then `reasoningModel` via `isVisionCapableModel` (`src/lib/model.ts`). If none match, the critique loop is skipped and logged once. |
| `UNSPLASH_ACCESS_KEY` | env | none | The Asset Scout returns an empty manifest immediately (before any network call) and the build falls back to `picsum.photos` placeholders with taste-derived (not literally semantic) seed words. |
| `MAX_SCOUTED_ASSETS` | env | `6` | — |

## Testing

`npm run test` (vitest). Every test file under `src/lib/taste/*.test.ts` is
pure-logic: no network, no LLM, no Playwright, no Unsplash API key required.
Covered: style library integrity, deterministic blending/fallback, design
system token generation, anti-cliché heuristics (including false-positive
guards), retrieval functions, brief composition, and asset query
differentiation across styles/industries.

**Deliberately not covered by automated tests** (these need a live provider,
a real API key, or a real browser, and are exercised by the manual QA
checklist below instead): the one-shot LLM refinement call, Unsplash
search/download, Playwright screenshot capture, and the vision-model critique
call.

## Manual QA checklist

1. Generate genuinely different site types from prompt alone - no taste input
   (luxury watch brand, architecture studio, Indian restaurant, SaaS startup,
   developer portfolio) - and confirm the results actually diverge: different
   *style families* (check each project's `Project.designDirection.direction
   .styleBlend`, not just accent color), typography, spacing rhythm,
   anti-pattern emphasis. This is the single most important check, and the one
   the automatic style-choice fix in "Automatic by design" exists for: the
   goal is that different prompts produce different style choices, not every
   untouched project quietly defaulting to the same style.
2. `ENABLE_VISUAL_CRITIQUE=false` - builds complete normally, no `critique`
   phase activity entries appear.
3. No `UNSPLASH_ACCESS_KEY` set - picsum placeholders with varied, taste-derived
   seed words; `Fragment.assetManifest` is empty; no errors.
4. A real `UNSPLASH_ACCESS_KEY` - real files land at `public/assets/*.webp` in
   the sandbox, render in the Preview tab, and `Fragment.assetManifest` carries
   photographer attribution.
5. An invalid provider key mid-taste-computation - the run still completes on
   the deterministic direction; a `"taste"` activity entry notes the fallback.
6. `VISION_MODEL` pointed at a nonexistent id - the critique loop skips
   cleanly; the rest of the pipeline is unaffected.
7. A follow-up message with no taste change - no new `"taste"`/`"critique"`
   activity entries; the cached `Project.designDirection` is reused.
8. Edit the taste profile via the project header's "Taste" dialog, then send
   any follow-up - a `"taste"` recompute *does* occur this time, and the design
   pass + visual critique re-run, while planning/scaffold are still skipped
   (the site's structure doesn't change, only its visual language).
