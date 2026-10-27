import type { ClicheFlag } from "./types";

/**
 * Code-level anti-AI-cliché detection - regex/text-scan heuristics over the
 * generated source, no LLM involved. Deterministic and fast, so it can run on
 * every design-pass turn for free.
 *
 * Never shown to the end user as a raw score - consumed only to give
 * designAgent/qaAgent concrete, evidence-backed findings instead of generic
 * "avoid AI-looking design" prose, and as a free pre-check the Visual Critique
 * Loop can consult alongside the vision model's judgment.
 */

const GRADIENT_PURPLE_RE = /bg-gradient-to-\w+[^"'`]{0,60}(from|via|to)-(indigo|violet|purple)-\d{2,3}/gi;
const ROUNDED_HEAVY_RE = /rounded-(full|2xl|3xl)\b/g;
const CLASSNAME_TOKEN_RE = /\b(?:rounded|bg-|text-|flex|grid)[\w-]*/g;
const GRID_COLS_3_RE = /grid-cols-3\b/g;
const ASYMMETRY_MARKER_RE = /(grid-cols-12|col-span-|md:col-span|lg:col-span|row-span)/g;
const CENTER_MARKER_RE = /(text-center|mx-auto|items-center\s+justify-center)/g;
const PLACEHOLDER_RE = /(lorem ipsum|feature one|feature two|your company( name)?|acme (inc|corp))/gi;
const HERO_HEADING_RE = /text-(5xl|6xl|7xl|8xl)[^"'`]{0,40}tracking-tight/;
const SHADOW_HEAVY_RE = /shadow-(lg|xl|2xl)\b/g;
const BORDER_OR_DIVIDER_RE = /\b(border|divide-)/g;

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length;
}

export function detectCliches(files: Record<string, string>): ClicheFlag[] {
  const entries = Object.entries(files).filter(([path]) => /\.(tsx|jsx)$/.test(path));
  const flags: ClicheFlag[] = [];
  if (entries.length === 0) return flags;

  const combined = entries.map(([, content]) => content).join("\n");

  // GRADIENT_PURPLE
  const gradientHits = entries.filter(([, c]) => GRADIENT_PURPLE_RE.test(c));
  GRADIENT_PURPLE_RE.lastIndex = 0;
  if (gradientHits.length > 0) {
    flags.push({
      code: "GRADIENT_PURPLE",
      description: "Indigo/violet/purple gradient found - a strong AI-generated tell.",
      severity: "high",
      evidence: gradientHits.map(([path]) => path).join(", "),
    });
  }

  // EXCESSIVE_ROUNDED
  const roundedCount = countMatches(combined, ROUNDED_HEAVY_RE);
  const classNameTokenCount = Math.max(1, countMatches(combined, CLASSNAME_TOKEN_RE));
  if (roundedCount >= 4 && roundedCount / classNameTokenCount > 0.05) {
    flags.push({
      code: "EXCESSIVE_ROUNDED",
      description: `${roundedCount} uses of rounded-full/2xl/3xl - reads as generic SaaS rather than intentional.`,
      severity: "medium",
    });
  }

  // REPEATED_THREE_COL_GRID
  const threeColCount = countMatches(combined, GRID_COLS_3_RE);
  if (threeColCount >= 2) {
    flags.push({
      code: "REPEATED_THREE_COL_GRID",
      description: `grid-cols-3 used ${threeColCount} times - likely the same "three identical cards" section repeated.`,
      severity: "medium",
    });
  }

  // CENTERED_EVERYTHING
  const centerCount = countMatches(combined, CENTER_MARKER_RE);
  const asymmetryCount = countMatches(combined, ASYMMETRY_MARKER_RE);
  if (centerCount >= 6 && asymmetryCount === 0) {
    flags.push({
      code: "CENTERED_EVERYTHING",
      description: `${centerCount} centering utilities used with no grid-cols-12/col-span asymmetry anywhere on the site.`,
      severity: "medium",
    });
  }

  // PLACEHOLDER_COPY
  const placeholderHits = entries.filter(([, c]) => PLACEHOLDER_RE.test(c));
  PLACEHOLDER_RE.lastIndex = 0;
  if (placeholderHits.length > 0) {
    flags.push({
      code: "PLACEHOLDER_COPY",
      description: "Literal placeholder copy left in (Lorem ipsum / \"Feature One\" / \"Your Company\").",
      severity: "high",
      evidence: placeholderHits.map(([path]) => path).join(", "),
    });
  }

  // WEAK_HERO_HIERARCHY
  const hasHeroLikeFile = entries.some(([path]) => /page\.tsx$|hero/i.test(path));
  if (hasHeroLikeFile && !HERO_HEADING_RE.test(combined)) {
    flags.push({
      code: "WEAK_HERO_HIERARCHY",
      description: "No heading uses a real display scale (text-5xl+ with tracking-tight) - hierarchy is weak.",
      severity: "low",
    });
  }

  // SHADOW_EVERYWHERE
  const shadowCount = countMatches(combined, SHADOW_HEAVY_RE);
  const borderCount = countMatches(combined, BORDER_OR_DIVIDER_RE);
  if (shadowCount >= 4 && borderCount === 0) {
    flags.push({
      code: "SHADOW_EVERYWHERE",
      description: `${shadowCount} heavy shadows used with zero borders/dividers anywhere - generic "card soup" look.`,
      severity: "low",
    });
  }

  return flags;
}
