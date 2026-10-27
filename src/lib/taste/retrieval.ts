import { detectCliches } from "./anti-cliche";
import { get_industry_guidance as _get_industry_guidance } from "./industry-guidance";
import { getStyle, GLOBAL_ANTI_PATTERNS } from "./style-library";
import { getTypographyPairings, type TypographyPairing } from "./typography-pairings";
import type { ClicheFlag, DesignDirection, IndustryGuidance, StyleDefinition } from "./types";

/**
 * The Taste Engine's retrieval surface - the 8 functions the spec asks an
 * agent to be able to query. Implemented as plain, narrow, independently
 * testable functions rather than agent-kit tools: they're consumed directly
 * by the pre-network taste computation (src/agent/taste-agent.ts) to build the
 * injected Design Brief for free, without spending a router turn asking for
 * text that can just be handed to the agent up front.
 *
 * The one exception is critique_design, wrapped as a real tool in
 * src/agent/taste-tools.ts and attached only to designAgent - that's the one
 * place in the pipeline where a turn spent re-querying mid-build is a
 * reasonable trade. See docs/taste-engine.md for the full rationale.
 */

export function get_design_direction(direction: DesignDirection): DesignDirection {
  return direction;
}

export function get_style_references(keys: string[]): StyleDefinition[] {
  return keys.map(getStyle).filter((s): s is StyleDefinition => s !== null);
}

export function get_typography_pairings(keys: string[]): TypographyPairing[] {
  return getTypographyPairings(keys);
}

export function get_color_palette(direction: DesignDirection): DesignDirection["palette"] {
  return direction.palette;
}

export function get_layout_patterns(keys: string[], industry?: string): string[] {
  const fromStyles = keys.flatMap((key) => getStyle(key)?.layoutTendency ?? []);
  const guidance = _get_industry_guidance(industry);
  const fromIndustry = guidance ? [`Typical pages: ${guidance.typicalPages.join(", ")}`] : [];
  return Array.from(new Set([...fromStyles, ...fromIndustry]));
}

export function get_anti_patterns(keys: string[]): string[] {
  const fromStyles = keys.flatMap((key) => getStyle(key)?.avoid ?? []);
  return Array.from(new Set([...GLOBAL_ANTI_PATTERNS, ...fromStyles]));
}

export function get_industry_guidance(industry: string | undefined | null): IndustryGuidance | null {
  return _get_industry_guidance(industry);
}

export function critique_design(files: Record<string, string>): { flags: ClicheFlag[] } {
  return { flags: detectCliches(files) };
}
