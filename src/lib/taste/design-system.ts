import type { DesignDirection, DesignSystem, TasteSliders } from "./types";

const DEFAULT_SLIDERS: TasteSliders = { boldness: 50, minimalism: 50, experimentation: 50, motion: 50 };

/** Style keys that mandate zero border-radius and no shadow, regardless of sliders. */
const HARD_EDGED_STYLES = new Set(["swiss", "brutalist"]);
/** Style keys that lean toward soft radius and layered shadow. */
const SOFT_STYLES = new Set(["luxury", "organic"]);

const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, n));

/** Picks from an ordered ladder by a 0-100 value - low value -> first rung. */
function rung<T>(value: number, ladder: T[]): T {
  const i = Math.min(ladder.length - 1, Math.floor((clamp(value) / 100) * ladder.length));
  return ladder[i];
}

/**
 * Turns a qualitative Design Direction + the 4 taste sliders into concrete,
 * implementable tokens. Pure and deterministic - same input always produces
 * the same output, so this is fully unit-testable with no LLM involved.
 *
 * Style dominates hard structural choices (a Swiss-leaning direction never
 * gets rounded corners no matter how "bold" the slider is); sliders scale the
 * softer, quantitative choices within whatever the style allows.
 */
export function buildDesignSystem(direction: DesignDirection, sliders?: Partial<TasteSliders>): DesignSystem {
  const s: TasteSliders = { ...DEFAULT_SLIDERS, ...sliders };
  const dominantKey = direction.styleBlend[0]?.key;
  const hardEdged = dominantKey ? HARD_EDGED_STYLES.has(dominantKey) : false;
  const soft = dominantKey ? SOFT_STYLES.has(dominantKey) : false;

  const heroSize = rung(s.boldness, ["text-5xl", "text-6xl", "text-7xl", "text-8xl"]);
  const h2Size = rung(s.boldness, ["text-2xl", "text-3xl", "text-4xl"]);

  const sectionPad = rung(s.minimalism, ["py-16", "py-20", "py-28", "py-32"]);
  const stackGap = rung(s.minimalism, ["gap-4", "gap-6", "gap-8", "gap-10"]);
  const inlineGap = rung(s.minimalism, ["gap-2", "gap-3", "gap-4"]);

  const radius = hardEdged
    ? { none: true, sm: "rounded-none", lg: "rounded-none" }
    : soft
      ? { none: false, sm: "rounded-lg", lg: "rounded-3xl" }
      : {
          none: false,
          sm: rung(s.experimentation, ["rounded-sm", "rounded-md", "rounded-lg"]),
          lg: rung(s.experimentation, ["rounded-md", "rounded-xl", "rounded-2xl"]),
        };

  const shadow: DesignSystem["shadow"] = hardEdged ? "none" : soft ? "layered" : "soft";

  const durationMs = Math.round(rung(s.motion, [0, 150, 250, 400]));
  const animationUse = s.motion > 10;

  return {
    typeScale: {
      hero: `${heroSize} tracking-tight leading-none`,
      h2: `${h2Size} tracking-tight`,
      h3: "text-xl md:text-2xl",
      body: "text-base leading-relaxed",
      small: "text-sm",
    },
    spacingScale: { section: sectionPad, stack: stackGap, inline: inlineGap },
    radius,
    shadow,
    button: hardEdged
      ? `${radius.sm} border-2 border-current font-medium px-6 py-3`
      : `${radius.lg} font-medium px-6 py-3${shadow !== "none" ? " shadow-sm" : ""}`,
    card: hardEdged
      ? `${radius.sm} border-2 p-6`
      : `${radius.sm} border p-6${shadow === "layered" ? " shadow-lg" : shadow === "soft" ? " shadow-sm" : ""}`,
    input: `${radius.sm} border px-4 py-2`,
    imageAspect: {
      hero: "aspect-[16/9]",
      portrait: "aspect-[3/4]",
      square: "aspect-square",
      wide: "aspect-[21/9]",
    },
    animation: {
      duration: `${durationMs}ms`,
      easing: hardEdged ? "linear" : "ease-out",
      use: animationUse,
    },
  };
}
