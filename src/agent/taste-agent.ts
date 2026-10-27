import { createAgent, type Message } from "@inngest/agent-kit";

import { buildDesignSystem } from "@/lib/taste/design-system";
import { composeDesignBrief } from "@/lib/taste/prompt-compose";
import { resolveDesignDirection } from "@/lib/taste/resolve";
import { listStyles } from "@/lib/taste/style-library";
import type { AssetRole, DesignDirection, DesignSystem, TasteInput } from "@/lib/taste/types";
import { TASTE_PROMPT } from "@/prompt-website";

/** Compact enough to stay cheap, complete enough for the model to tell styles apart. */
function styleLibrarySummary(): string {
  return listStyles()
    .map(
      (s) =>
        `- ${s.key}: ${s.label} — ${s.summary} Traits: ${s.characteristics.slice(0, 3).join("; ")}.`,
    )
    .join("\n");
}

export interface ComputeDesignDirectionArgs {
  prompt: string;
  tasteInput: TasteInput;
  /** makeModelFactory(...) result - (modelId, temperature, maxTokens) => model. */
  model: (modelId: string, temperature?: number, maxTokens?: number) => unknown;
  reasoningModel: string;
  /** ENABLE_TASTE_ENGINE - when false, skips the LLM call entirely (deterministic only). */
  enableLLM: boolean;
  onFallback?: (reason: string) => void;
}

export interface ComputedTaste {
  direction: DesignDirection;
  system: DesignSystem;
  brief: string;
  assetPlan: AssetRole[];
  seedWords: string[];
}

const DEFAULT_ASSET_PLAN: AssetRole[] = [
  { id: "hero", role: "hero", description: "the main hero image" },
  { id: "about", role: "about", description: "an image supporting the about/story section" },
];

/** Best-effort keyword-derived roles, used only when the LLM refinement is unavailable or added nothing. */
function inferAssetPlan(prompt: string): AssetRole[] {
  const p = prompt.toLowerCase();
  const roles: AssetRole[] = [...DEFAULT_ASSET_PLAN];
  if (/\bmenu|dish|food|restaurant|cafe\b/.test(p)) {
    roles.push({ id: "menu-item", role: "gallery", description: "a food or interior shot" });
  }
  if (/\bteam|founder|staff\b/.test(p)) {
    roles.push({ id: "team", role: "team", description: "a team or founder photo" });
  }
  if (/\bproject|portfolio|case study|gallery\b/.test(p)) {
    roles.push({ id: "project-1", role: "gallery", description: "a project or case-study image" });
  }
  if (/\bproduct\b/.test(p)) {
    roles.push({ id: "product", role: "product", description: "a product shot" });
  }
  return roles;
}

/**
 * The model's asset plan, reduced to what the scout can safely use. It arrives
 * as raw JSON, and each id becomes a file name (public/assets/<id>.webp), so an
 * id is reduced to a slug rather than trusted.
 */
function cleanAssetPlan(raw: unknown): AssetRole[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AssetRole[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const { id, role, description, query } = entry as Record<string, unknown>;
    if (typeof id !== "string" || typeof role !== "string") continue;
    const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      id: slug,
      role,
      description: typeof description === "string" ? description : "",
      ...(typeof query === "string" && query.trim() ? { query: query.trim().slice(0, 80) } : {}),
    });
  }
  return out;
}

function seedWordsFrom(direction: DesignDirection): string[] {
  const words = [
    ...direction.styleBlend.map((b) => b.key),
    direction.palette.accent,
    direction.industry,
  ]
    .filter((w): w is string => Boolean(w))
    .flatMap((w) => w.split(/\s+/))
    .map((w) => w.replace(/[^a-z0-9-]/gi, "").toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(words)).slice(0, 8);
}

/** Mirrors the existing parseAgentOutput helper in run-website-task.ts - a
 *  text message's content is either a plain string or an array of parts. */
const textOf = (message: Message | undefined): string => {
  if (!message || !("content" in message) || !("type" in message) || message.type !== "text") return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => String(part)).join("");
  return "";
};

/** Extracts the first {...} JSON object from a model's reply, tolerating stray prose around it. */
function extractJson(text: string): Record<string, unknown> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

interface TasteRefinement {
  /** Only present when the user didn't already choose a style - see computeDesignDirection. */
  styleKeys?: string[];
  blend?: Record<string, number>;
  narrative?: string;
  accent?: string;
  accentHex?: string;
  headingFont?: string;
  bodyFont?: string;
  imageryDirection?: string;
  extraAntiPatterns?: string[];
  assetPlan?: { id?: unknown; role?: unknown; description?: unknown; query?: unknown }[];
}

/**
 * Resolves the Design Direction for a website-mode run.
 *
 * There is no user-facing style picker by default - Pixe chooses the style
 * itself, the way a creative director reads a brief rather than handing the
 * client a swatch book. Concretely:
 *
 *  - If the caller already has an explicit style choice (tasteInput.styleKeys
 *    or .blend - reserved for a future power-user/API override, not exposed
 *    in the UI today), that choice is respected: the deterministic blend
 *    (src/lib/taste/resolve.ts) resolves it, and the LLM only refines
 *    cosmetic fields (color/type/imagery) within it.
 *  - Otherwise, the ONE-SHOT LLM call itself picks styleKeys/blend from the
 *    library based on the prompt alone (see TASTE_PROMPT), and THAT choice -
 *    not a fixed default - becomes the deterministic base the rest of the
 *    direction (traits, anti-patterns, design system) is built from.
 *
 * Either way, the deterministic resolve is what actually runs and cannot
 * fail; the LLM only ever chooses WHICH style to resolve (when the caller
 * didn't) and refines specifics on top. Any LLM failure (timeout, bad JSON,
 * thrown error) falls back to the library's documented default style - this
 * is the entire "taste engine unavailable" contingency.
 */
export async function computeDesignDirection(args: ComputeDesignDirectionArgs): Promise<ComputedTaste> {
  const userChoseStyle = Boolean(args.tasteInput.styleKeys?.length || args.tasteInput.blend);
  let direction = resolveDesignDirection(args.tasteInput);
  let assetPlan: AssetRole[] = inferAssetPlan(args.prompt);

  if (args.enableLLM) {
    try {
      const refinement = await withTimeout(refineWithLLM(args, direction, userChoseStyle), 30_000);
      if (refinement) {
        // The model was asked to choose a style only when the caller hadn't -
        // re-resolve against ITS choice instead of the untouched default, so
        // "Pixe decides" actually picks a different family per project rather
        // than always refining the same fallback style's cosmetics.
        const base =
          !userChoseStyle && refinement.styleKeys?.length
            ? resolveDesignDirection({
                ...args.tasteInput,
                styleKeys: refinement.styleKeys,
                blend: refinement.blend,
              })
            : direction;

        direction = {
          ...base,
          narrative: refinement.narrative || base.narrative,
          typography: {
            heading: refinement.headingFont || base.typography.heading,
            body: refinement.bodyFont || base.typography.body,
            pairingNote:
              refinement.headingFont && refinement.bodyFont
                ? `${refinement.headingFont} + ${refinement.bodyFont}`
                : base.typography.pairingNote,
          },
          palette: {
            ...base.palette,
            accent: refinement.accent || base.palette.accent,
            accentHex: refinement.accentHex,
          },
          imageryDirection: refinement.imageryDirection || base.imageryDirection,
          // Union, never a replacement - the deterministic anti-patterns are guarantees.
          antiPatterns: Array.from(
            new Set([...base.antiPatterns, ...(refinement.extraAntiPatterns ?? [])]),
          ),
        };
        const planned = cleanAssetPlan(refinement.assetPlan);
        if (planned.length) {
          assetPlan = planned;
        }
      }
    } catch (e) {
      args.onFallback?.((e as Error)?.message ?? String(e));
      // direction/assetPlan already hold the deterministic/heuristic values.
    }
  }

  const system = buildDesignSystem(direction, args.tasteInput.sliders);
  const brief = composeDesignBrief(direction, system);
  return { direction, system, brief, assetPlan, seedWords: seedWordsFrom(direction) };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`taste refinement timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

async function refineWithLLM(
  args: ComputeDesignDirectionArgs,
  deterministic: DesignDirection,
  userChoseStyle: boolean,
): Promise<TasteRefinement | null> {
  const tasteAgent = createAgent({
    name: "taste-agent",
    description: "Chooses (or refines) the design direction for this specific project",
    system: TASTE_PROMPT.replace("{{STYLE_LIBRARY}}", styleLibrarySummary()),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    model: args.model(args.reasoningModel, 0.4, 1024) as any,
  });

  const userMessage = [
    userChoseStyle
      ? `The user already chose this style blend - refine cosmetics only, leave styleKeys/blend out of your response:\n${JSON.stringify(deterministic.styleBlend)}`
      : `No style has been chosen yet - that's your decision to make from the request below.`,
    "",
    `The user's request: ${args.prompt}`,
    args.tasteInput.freeText ? `Extra style notes from the user: ${args.tasteInput.freeText}` : "",
    args.tasteInput.industry ? `Industry: ${args.tasteInput.industry}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const { output } = await tasteAgent.run(userMessage);
  const text = textOf((output as Message[])?.[0]);
  if (!text) return null;
  return extractJson(text) as TasteRefinement | null;
}
