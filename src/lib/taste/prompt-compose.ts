import type { DesignDirection, DesignSystem } from "./types";

/**
 * Keeps this a BRIEF, never the whole library. Tested directly in
 * prompt-compose.test.ts - if a change makes this balloon, the test catches it.
 *
 * Raised from 2600 when the brief started naming components to build: at 2600
 * the default direction came out at exactly 2600 and hard-cut mid-word, which
 * the cap test happily passed because a truncated string is still under the
 * cap. prompt-compose.test.ts now asserts the real property - that the default
 * brief is never truncated at all.
 */
export const DESIGN_BRIEF_CHAR_BUDGET = 3200;

/** Composes the Design Brief text block injected into agent prompts. */
export function composeDesignBrief(direction: DesignDirection, system: DesignSystem): string {
  const lines: string[] = [
    "DESIGN BRIEF (specific to this project - follow this, not generic advice):",
    "",
    `Visual language: ${direction.narrative}`,
    "",
    `Typography: ${direction.typography.pairingNote}`,
    `Type scale: hero ${system.typeScale.hero}, h2 ${system.typeScale.h2}, body ${system.typeScale.body}`,
    "",
    `Color: ${direction.palette.approach}. Primary accent: ${direction.palette.accent}.`,
    "",
    // rules[0] is usually layoutTendency[0], which is also `grid` - printing
    // both spent budget repeating one sentence verbatim.
    `Layout: ${direction.layout.grid}. ${direction.layout.rules
      .filter((rule) => rule !== direction.layout.grid)
      .join("; ")}.`,
    `Spacing: section padding ${system.spacingScale.section}, stack gaps ${system.spacingScale.stack}.`,
    "",
    `Shape: ${direction.shapeLanguage.join(", ")}. Radius: ${system.radius.none ? "none" : system.radius.lg}. Shadow: ${system.shadow}.`,
    "",
    `Imagery: ${direction.imageryDirection}.`,
    `Motion: ${direction.motionPhilosophy}${system.animation.use ? ` (~${system.animation.duration} transitions)` : " (effectively static)"}.`,
    ...(direction.motionSpec
      ? [
          `Easing: ${direction.motionSpec.easing}. Durations: ${direction.motionSpec.duration}.`,
          `Reveal trigger: ${direction.motionSpec.trigger}.`,
        ]
      : []),
    "",
    /*
     * The only part of this brief that says what to BUILD rather than how the
     * result should feel. Everything above can be followed to the letter and
     * still produce a heading, three cards and a footer; this is what stops
     * that.
     */
    ...(direction.signatureComponents?.length
      ? [
          "Build these where the content suits them (not all of them, every time):",
          ...direction.signatureComponents.map((c) => `- ${c}`),
          "",
        ]
      : []),
    "Avoid:",
    ...direction.antiPatterns.slice(0, 10).map((a) => `- ${a}`),
  ];

  const text = lines.join("\n");
  if (text.length <= DESIGN_BRIEF_CHAR_BUDGET) return text;

  // Trim anti-patterns first (least likely to be load-bearing at the margin),
  // then hard-cut as a last resort - this should be rare given the line budget
  // above, but the cap must hold regardless of future content growth.
  const trimmed = [
    ...lines.slice(0, lines.indexOf("Avoid:") + 1),
    ...direction.antiPatterns.slice(0, 5).map((a) => `- ${a}`),
  ].join("\n");

  if (trimmed.length <= DESIGN_BRIEF_CHAR_BUDGET) return trimmed;

  // Cut at a word boundary. A brief ending "- indigo/violet/pu" reads as a
  // corrupted prompt rather than a truncated one, and half an anti-pattern is
  // worse than none of it.
  const cut = trimmed.slice(0, DESIGN_BRIEF_CHAR_BUDGET - 1);
  const boundary = cut.lastIndexOf(" ");
  return (boundary > DESIGN_BRIEF_CHAR_BUDGET - 120 ? cut.slice(0, boundary) : cut) + "…";
}
