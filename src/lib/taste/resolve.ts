import { DEFAULT_STYLE_KEY, GLOBAL_ANTI_PATTERNS, getStyle } from "./style-library";
import type { DesignDirection, StyleDefinition, TasteInput } from "./types";

/**
 * Deterministic style resolution - the guaranteed fallback layer.
 *
 * Pure, no I/O, cannot fail. This is the entire implementation of "taste
 * engine unavailable -> use a sensible default direction": it always runs
 * first, and computeDesignDirection() (src/agent/taste-agent.ts) only ever
 * refines what this returns, never replaces it wholesale.
 */

interface WeightedStyle {
  style: StyleDefinition;
  weight: number;
}

/** Resolves which styles are in play and their normalized weights. Never empty. */
function resolveBlend(input: TasteInput): WeightedStyle[] {
  const raw: Record<string, number> = {};

  if (input.blend) {
    for (const [key, weight] of Object.entries(input.blend)) {
      if (typeof weight === "number" && weight > 0) raw[key] = (raw[key] ?? 0) + weight;
    }
  }

  // styleKeys with no explicit blend weight are treated as equal weight,
  // dominant-first (the first key gets a slight edge so a single choice is
  // unambiguous rather than a 50/50 tie).
  if (Object.keys(raw).length === 0 && input.styleKeys?.length) {
    input.styleKeys.forEach((key, i) => {
      raw[key] = input.styleKeys!.length - i;
    });
  }

  const known: WeightedStyle[] = [];
  for (const [key, weight] of Object.entries(raw)) {
    const style = getStyle(key);
    if (style) known.push({ style, weight });
  }

  if (known.length === 0) {
    // Nothing usable was specified, or every key was unrecognized - fall back
    // to the documented default rather than throwing or returning nothing.
    const fallback = getStyle(DEFAULT_STYLE_KEY);
    if (!fallback) throw new Error(`DEFAULT_STYLE_KEY "${DEFAULT_STYLE_KEY}" is missing from STYLE_LIBRARY`);
    return [{ style: fallback, weight: 1 }];
  }

  const total = known.reduce((sum, w) => sum + w.weight, 0);
  return known
    .map((w) => ({ style: w.style, weight: w.weight / total }))
    .sort((a, b) => b.weight - a.weight);
}

/** Picks up to `count` items proportionally across styles, dominant style first, no duplicates. */
function proportionalMerge(blend: WeightedStyle[], pick: (s: StyleDefinition) => string[], cap: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const { style, weight } of blend) {
    const items = pick(style);
    const take = blend.length === 1 ? items.length : Math.max(1, Math.round(items.length * weight));
    for (const item of items.slice(0, take)) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

export function resolveDesignDirection(input: TasteInput): DesignDirection {
  const blend = resolveBlend(input);
  const dominant = blend[0].style;
  const secondary = blend[1]?.style;

  const antiPatterns = Array.from(
    new Set([...GLOBAL_ANTI_PATTERNS, ...blend.flatMap((w) => w.style.avoid)]),
  );

  const narrative = secondary
    ? `${dominant.label} as the primary language (${Math.round(blend[0].weight * 100)}%), ` +
      `with ${secondary.label} influence (${Math.round(blend[1].weight * 100)}%). ${dominant.summary}`
    : dominant.summary;

  return {
    narrative,
    styleBlend: blend.map((w) => ({ key: w.style.key, weight: Number(w.weight.toFixed(2)) })),
    typography: {
      heading: dominant.typography.pairingHint.split("+")[0]?.trim() ?? dominant.typography.pairingHint,
      body: dominant.typography.pairingHint.split("+")[1]?.trim() ?? dominant.typography.pairingHint,
      pairingNote: dominant.typography.pairingHint,
    },
    palette: {
      accent: dominant.colorTendency.exampleAccents[0] ?? "a single confident accent",
      neutrals: dominant.colorTendency.approach,
      approach: dominant.colorTendency.approach,
    },
    layout: {
      grid: dominant.layoutTendency[0] ?? "asymmetric grid",
      rhythm: dominant.typography.scaleHint,
      rules: proportionalMerge(blend, (s) => s.layoutTendency, 5),
    },
    shapeLanguage: proportionalMerge(blend, (s) => s.shapeLanguage, 4),
    imageryDirection: secondary
      ? `${dominant.imageryDirection}; occasionally informed by ${secondary.imageryDirection}`
      : dominant.imageryDirection,
    motionPhilosophy: dominant.motionPhilosophy,
    /*
     * From the dominant style only, not merged.
     *
     * Blending two styles' component vocabularies produces a site doing both
     * and committing to neither - a marquee from one and an editorial
     * pull-quote from the other. The dominant style decides what gets built;
     * the secondary still colours tone, type and layout above.
     */
    signatureComponents: dominant.signatureComponents,
    motionSpec: dominant.motionSpec,
    antiPatterns,
    industry: input.industry,
  };
}
