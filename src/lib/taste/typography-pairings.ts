export interface TypographyPairing {
  heading: string;
  body: string;
  note: string;
}

/**
 * Named, curated pairings per style - concrete enough for the coding agent to
 * actually load a font, not just "a serif" / "a sans".
 */
export const TYPOGRAPHY_PAIRINGS: Record<string, TypographyPairing[]> = {
  editorial: [
    { heading: "Fraunces", body: "Inter", note: "high-contrast serif display against a quiet grotesk body" },
    { heading: "Playfair Display", body: "Source Sans 3", note: "classic magazine pairing, dramatic display scale" },
  ],
  swiss: [
    { heading: "Inter", body: "Inter", note: "single family, hierarchy from weight and size only" },
    { heading: "IBM Plex Sans", body: "IBM Plex Sans", note: "technical grotesk, consistent throughout" },
  ],
  brutalist: [
    { heading: "Archivo Black", body: "IBM Plex Mono", note: "heavy condensed display against a raw monospace body" },
    { heading: "Space Grotesk", body: "Space Mono", note: "geometric display, mono body for a raw/technical feel" },
  ],
  luxury: [
    { heading: "Cormorant Garamond", body: "Aktiv Grotesk / Inter", note: "refined high-contrast serif, light-weight sans body" },
    { heading: "Canela / Fraunces", body: "Neue Haas Grotesk / Inter", note: "editorial-luxury pairing, generous line-height" },
  ],
  organic: [
    { heading: "Fraunces (soft optical size)", body: "Nunito Sans", note: "warm humanist serif with a friendly rounded body" },
    { heading: "Recoleta", body: "Karla", note: "rounded display warmth against a clean humanist body" },
  ],
  futuristic: [
    { heading: "Space Grotesk", body: "JetBrains Mono", note: "geometric display, monospace for labels/data" },
    { heading: "Sora", body: "IBM Plex Mono", note: "technical sans display against dense monospace detail" },
  ],
};

export function getTypographyPairings(keys: string[]): TypographyPairing[] {
  const seen = new Set<string>();
  const out: TypographyPairing[] = [];
  for (const key of keys) {
    for (const pairing of TYPOGRAPHY_PAIRINGS[key] ?? []) {
      const id = `${pairing.heading}::${pairing.body}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(pairing);
    }
  }
  return out;
}
