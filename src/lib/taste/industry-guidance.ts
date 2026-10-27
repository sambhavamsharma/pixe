import type { IndustryGuidance } from "./types";

/**
 * A small curated map from a free-text industry guess to structural guidance.
 * Deliberately not exhaustive - get_industry_guidance returns null for
 * anything unrecognized, and the caller just omits that section. A restaurant
 * should not look like a SaaS dashboard; this is what tells the agent a
 * restaurant needs a menu and reservations, not a pricing table.
 */
export const INDUSTRY_GUIDANCE: Record<string, IndustryGuidance> = {
  restaurant: {
    label: "Restaurant / cafe",
    typicalPages: ["hero", "menu", "about", "reservations", "location"],
    toneHints: ["warm", "appetite-driven imagery", "no pricing-table energy"],
  },
  saas: {
    label: "SaaS / software product",
    typicalPages: ["hero", "features", "pricing", "testimonials", "cta"],
    toneHints: ["clear value proposition", "product screenshots or UI mockups", "trust signals"],
  },
  portfolio: {
    label: "Personal / developer portfolio",
    typicalPages: ["hero", "projects", "about", "contact"],
    toneHints: ["the work is the hero, not a stock photo of the person", "personality over polish"],
  },
  "professional-services": {
    label: "Professional services (law, consulting, finance)",
    typicalPages: ["hero", "services", "about", "team", "contact"],
    toneHints: ["credibility and trust over playfulness", "restrained, not flashy"],
  },
  ecommerce: {
    label: "E-commerce / product",
    typicalPages: ["hero", "product-grid", "product-detail", "about", "cart-cta"],
    toneHints: ["product photography is the priority", "clear pricing and CTA"],
  },
  nonprofit: {
    label: "Nonprofit / cause",
    typicalPages: ["hero", "mission", "impact", "donate", "about"],
    toneHints: ["human, story-driven imagery", "clear, single donate CTA - not buried"],
  },
  "real-estate": {
    label: "Real estate / property",
    typicalPages: ["hero", "listings", "about", "contact"],
    toneHints: ["large property photography", "trust and local-market credibility"],
  },
  agency: {
    label: "Creative agency / studio",
    typicalPages: ["hero", "work", "services", "about", "contact"],
    toneHints: ["the portfolio work should visually dominate", "distinctive point of view, not generic corporate"],
  },
  healthcare: {
    label: "Healthcare / medical practice",
    typicalPages: ["hero", "services", "team", "appointments", "contact"],
    toneHints: ["calm, trustworthy, accessible", "clear appointment/contact path"],
  },
  education: {
    label: "Education / courses",
    typicalPages: ["hero", "courses", "about", "testimonials", "enroll-cta"],
    toneHints: ["approachable but credible", "clear path to enrolling or learning more"],
  },
  architecture: {
    label: "Architecture studio",
    typicalPages: ["hero", "projects", "about", "contact"],
    toneHints: ["large architectural photography is the point", "sparse, confident, minimal UI chrome"],
  },
};

export function get_industry_guidance(industry: string | undefined | null): IndustryGuidance | null {
  if (!industry) return null;
  return INDUSTRY_GUIDANCE[industry.trim().toLowerCase()] ?? null;
}
