/**
 * Shared types for the Taste Engine.
 *
 * A StyleDefinition is developer-authored reference data (src/lib/taste/style-
 * library.ts). A TasteInput is what a user actually chose for one project. A
 * DesignDirection is what the engine decided to do about it - the contract the
 * website-generation agents build against. A DesignSystem turns that decision
 * into concrete, implementable tokens.
 */

export interface StyleDefinition {
  key: string;
  label: string;
  /** One sentence, always safe to inline into a prompt without a token budget. */
  summary: string;
  characteristics: string[];
  typography: { pairingHint: string; scaleHint: string };
  colorTendency: { approach: string; exampleAccents: string[] };
  layoutTendency: string[];
  shapeLanguage: string[];
  motionPhilosophy: string;
  imageryDirection: string;
  /**
   * Named, buildable patterns this style is made of.
   *
   * The rest of a StyleDefinition describes how a site should feel. This says
   * what to actually build - "bento grid with varying spans", "spotlight card
   * whose border follows the cursor". Without it a brief can be followed
   * faithfully and still produce something ordinary, because "layered depth
   * and purposeful motion" is a description of a result, not an instruction.
   */
  signatureComponents?: string[];
  /**
   * Motion constants, when the style has opinions precise enough to name.
   *
   * An easing curve and a trigger convention are the difference between
   * animation that reads as designed and animation that reads as default.
   */
  motionSpec?: {
    easing: string;
    duration: string;
    trigger: string;
  };
  /** Style-specific anti-patterns, unioned with GLOBAL_ANTI_PATTERNS at resolve time. */
  avoid: string[];
  /** Style keys this one blends coherently with. Advisory only - any pair can be requested. */
  goesWellWith?: string[];
}

export interface TasteSliders {
  /** 0-100. Low = safe/conventional, high = confident/attention-grabbing. */
  boldness: number;
  /** 0-100. Low = dense, high = airy/generous whitespace. */
  minimalism: number;
  /** 0-100. Low = conventional grid, high = unusual/asymmetric composition. */
  experimentation: number;
  /** 0-100. Low = static, high = expressive motion. */
  motion: number;
}

export interface TasteInput {
  /** 1-2 style keys from STYLE_LIBRARY. Unknown keys are dropped, not thrown on. */
  styleKeys?: string[];
  /** Weight per style key. Need not sum to 1 - normalized at resolve time. */
  blend?: Record<string, number>;
  sliders?: Partial<TasteSliders>;
  /** e.g. "more Apple-like but don't copy Apple". Capped ~500 chars by the tRPC schema. */
  freeText?: string;
  industry?: string;
  audience?: string;
}

export interface DesignDirection {
  /** 2-4 sentence bespoke brief for this specific project. */
  narrative: string;
  styleBlend: { key: string; weight: number }[];
  typography: { heading: string; body: string; pairingNote: string };
  palette: { accent: string; accentHex?: string; neutrals: string; approach: string };
  layout: { grid: string; rhythm: string; rules: string[] };
  shapeLanguage: string[];
  imageryDirection: string;
  motionPhilosophy: string;
  /** Carried through from the dominant style so the brief can name them. */
  signatureComponents?: string[];
  motionSpec?: { easing: string; duration: string; trigger: string };
  /** Union of global + every blended style's own `avoid` + any LLM-added ones. Never an intersection. */
  antiPatterns: string[];
  industry?: string;
}

export interface DesignSystem {
  typeScale: { hero: string; h2: string; h3: string; body: string; small: string };
  spacingScale: { section: string; stack: string; inline: string };
  radius: { none: boolean; sm: string; lg: string };
  shadow: "none" | "soft" | "layered";
  /** Short recipe descriptions (Tailwind-class intent), not literal component code. */
  button: string;
  card: string;
  input: string;
  imageAspect: Record<string, string>;
  animation: { duration: string; easing: string; use: boolean };
}

export interface AssetRole {
  id: string;
  role: string;
  description: string;
  aspect?: string;
  /** Search keywords for the photo's subject, written by the taste LLM. */
  query?: string;
}

export interface AssetManifestEntry {
  id: string;
  role: string;
  path: string;
  width: number;
  height: number;
  alt: string;
  source: "unsplash" | "openverse" | "picsum";
  sourceUrl?: string;
  photographer?: string;
  photographerUrl?: string;
  license?: string;
  /** Credit line to show on the site - required by CC BY / BY-SA licenses. */
  attribution?: string;
}

export interface ClicheFlag {
  code: string;
  description: string;
  severity: "low" | "medium" | "high";
  evidence?: string;
}

export interface IndustryGuidance {
  label: string;
  typicalPages: string[];
  toneHints: string[];
}
