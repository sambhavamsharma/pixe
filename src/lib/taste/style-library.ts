import type { StyleDefinition } from "./types";

/**
 * The curated Style Library.
 *
 * This is developer-authored reference data, not user data - it's a plain TS
 * module (not JSON, not a DB table) so a malformed entry fails at compile time
 * and the whole thing is importable into a test with zero I/O.
 *
 * To add a new style: add an entry here with every field filled in (see
 * StyleDefinition in ./types.ts), then run `npm run test` -
 * style-library.test.ts fails loudly on a missing/empty field. See
 * docs/taste-engine.md for a full worked example.
 */
export const STYLE_LIBRARY: Record<string, StyleDefinition> = {
  /*
   * The default, and the most opinionated entry here.
   *
   * Every other style describes a feeling and trusts the model to realise it.
   * That produced competent, forgettable pages: a heading, three cards, a
   * footer. This one names the components and the motion constants, because
   * the difference between "dark and cinematic" and something that actually
   * looks designed is a specific list of things to build.
   */
  cinematic: {
    key: "cinematic",
    label: "Cinematic",
    summary:
      "Dark, motion-rich and premium: near-black surfaces lit by soft accent glows, staggered reveals on scroll, and components that respond to every hover.",
    characteristics: [
      "Near-black base (#030303 / zinc-950) - never pure black, which flattens depth",
      "Depth from layered light: blurred radial glows at low opacity, a 3-5% grid or dot pattern, hairline white/10 borders",
      "One accent hue family only, appearing as glow, gradient and border-light rather than flat fill",
      "Motion is the personality - staggered entrances, scroll-triggered reveals, number tweens",
      "Every interactive element responds: buttons scale, cards lift, links brighten",
      "A single light section may appear as a deliberate contrast break",
    ],
    typography: {
      pairingHint:
        "one geometric sans throughout (Geist or Inter) + tight tracking, with small uppercase wide-tracked labels as the only second voice",
      scaleHint:
        "hero 56-80px at weight 500 with -0.03em tracking; section titles 36-48px; body 16-18px in zinc-400",
    },
    colorTendency: {
      approach:
        "zinc/neutral surfaces and text, with one accent hue used only where attention is earned - CTA glow, gradient on one or two hero keywords, active nav, chart lines",
      exampleAccents: ["indigo to violet", "emerald", "electric cyan", "warm amber"],
    },
    layoutTendency: [
      "bento grid of feature cards with varying column and row spans, not a row of equal boxes",
      "sticky nav with blurred backdrop that appears after scroll",
      "each section built around exactly one focal moment - a glow, an animation, or a number",
      "generous vertical rhythm between sections, content held to a deliberate max-width",
    ],
    shapeLanguage: [
      "consistent medium radius, chosen once and reused",
      "hairline borders in white/10 that brighten on hover",
      "glow as the shadow equivalent - coloured, soft, wide",
    ],
    motionPhilosophy:
      "entrances stagger and settle; only marquees and slow pulses loop, and then only to signal aliveness",
    imageryDirection:
      "abstract renders, gradient meshes and product surfaces on dark backgrounds; never stock photography of people at desks",
    signatureComponents: [
      "animated hero: staggered fade + blur + slide-up reveal on load, one soft gradient orb behind the headline",
      "primary button with a sweeping sheen or gradient border on hover, scale on press, wide accent glow",
      "bento feature grid: icons in glowing rounded tiles, mixed spans, border brightens and card lifts on hover",
      "spotlight card whose border lights up radially following the cursor, driven by CSS variables set on mouse move",
      "marquee strip scrolling infinitely with edge fade masks",
      "counters that tween up when scrolled into view",
      "FAQ accordion with smoothly animated height",
    ],
    motionSpec: {
      easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      duration: "300-600ms, springs for anything interactive",
      trigger: "whileInView with viewport={{ once: true, margin: \"-80px\" }}",
    },
    avoid: [
      "pure-black-backgrounds",
      "more-than-one-accent-hue",
      "rainbow-gradients",
      "light-corporate-blue-palettes",
      "animation-that-delays-or-blocks-content",
      "looping-animation-that-is-merely-decorative",
    ],
    goesWellWith: ["futuristic", "swiss", "luxury"],
  },
  editorial: {
    key: "editorial",
    label: "Editorial",
    summary:
      "Magazine-inspired: strong typography carries the page, imagery runs large, composition is asymmetric rather than centered.",
    characteristics: [
      "Typography-led hierarchy - headlines are a design element, not just copy",
      "Asymmetric, column-based composition rather than centered blocks",
      "Large, full-bleed or off-grid imagery",
      "Thin rules and dividers instead of boxes and cards",
      "Generous, intentional whitespace used as a compositional tool",
      "Section layouts vary - no single template repeated down the page",
      "Pull quotes and oversized captions treated as graphic elements",
    ],
    typography: {
      pairingHint: "high-contrast serif display + a quiet, modern grotesk body",
      scaleHint: "dramatic jump between display and body sizes; tight leading on display type",
    },
    colorTendency: {
      approach: "warm neutral base (off-white, warm grey) with one confident, slightly muted accent",
      exampleAccents: ["terracotta", "muted crimson", "ink navy", "olive"],
    },
    layoutTendency: [
      "12-column grid used asymmetrically - text and image rarely split 50/50",
      "Sections alternate alignment (left-heavy, then right-heavy, then full-width image)",
      "Numbered or lettered section markers instead of icons",
    ],
    shapeLanguage: ["low or zero border-radius", "thin 1px rules", "no drop shadows"],
    motionPhilosophy: "restrained - a slow fade/slide on scroll reveal, nothing bouncy or attention-seeking",
    imageryDirection: "large-crop editorial photography, natural light, mixed aspect ratios rather than uniform thumbnails",
    avoid: [
      "generic-saas-cards",
      "centered-hero-with-two-buttons",
      "uniform-thumbnail-grid",
      "stock-icon-feature-list",
    ],
    goesWellWith: ["luxury", "swiss"],
  },

  swiss: {
    key: "swiss",
    label: "Swiss / Modernist",
    summary:
      "International Typographic Style: a strict mathematical grid, functional hierarchy, and almost no decoration.",
    characteristics: [
      "Strict, visible grid - elements align to it precisely, nothing floats free",
      "Typography does the work of hierarchy; size/weight, not color, signals importance",
      "Mathematical, consistent spacing rhythm (a single base unit multiplied throughout)",
      "Strong left-alignment; centering is used sparingly and deliberately",
      "Minimal to no decorative elements - every mark on the page is functional",
      "High information density handled through structure, not clutter",
    ],
    typography: {
      pairingHint: "a single neutral grotesk (e.g. Helvetica/Inter-like) at two or three weights, rarely a second family",
      scaleHint: "restrained scale - hierarchy comes from weight and spacing more than dramatic size jumps",
    },
    colorTendency: {
      approach: "near-monochrome: black/white/one grey ramp plus exactly one accent, used sparingly",
      exampleAccents: ["signal red", "cobalt blue", "safety orange"],
    },
    layoutTendency: [
      "12-column grid, strictly respected column spans",
      "Consistent baseline grid for vertical rhythm",
      "Content blocks are rectangles aligned to the grid, never overlapping it",
    ],
    shapeLanguage: ["zero border-radius", "thin rules for structure", "no shadows, no gradients"],
    motionPhilosophy: "near-static; if anything moves, it's an instant, functional state change, not a flourish",
    imageryDirection: "documentary/functional photography or none at all - type and grid can carry the whole page",
    avoid: [
      "rounded-pill-buttons",
      "drop-shadow-everywhere",
      "gradient-accents",
      "decorative-icons-without-function",
      "centered-everything",
    ],
    goesWellWith: ["editorial", "luxury"],
  },

  brutalist: {
    key: "brutalist",
    label: "Neo-Brutalist",
    summary:
      "Raw and confrontational: visible borders, hard shadows, oversized type, and deliberately unpolished edges.",
    characteristics: [
      "Thick, visible borders on nearly everything - structure is shown, not hidden",
      "Hard-edged offset shadows (not soft/blurred) used as a graphic device",
      "Oversized, often condensed or mono display type",
      "High, sometimes jarring contrast - pure black/white plus one loud color",
      "Intentional imperfection: slight misalignment, raw HTML-ish elements, unrounded corners",
      "Dense, unapologetic layouts - not everything is given room to breathe",
    ],
    typography: {
      pairingHint: "a heavy condensed/grotesk display paired with a monospace or plain system-feeling body",
      scaleHint: "extreme scale jumps - huge display type against small, dense body copy",
    },
    colorTendency: {
      approach: "stark: pure black + pure white + exactly one saturated, unmixed accent",
      exampleAccents: ["acid yellow", "hot pink", "safety orange", "electric blue"],
    },
    layoutTendency: [
      "boxy, visibly-bordered sections rather than seamless flow",
      "elements butt against each other or the viewport edge rather than floating in whitespace",
      "asymmetric but grid-visible - the structure is part of the aesthetic, shown not hidden",
    ],
    shapeLanguage: ["zero border-radius, ever", "thick (2-4px) solid borders", "hard offset shadows, never soft/blurred"],
    motionPhilosophy: "abrupt, mechanical - snap transitions or none at all, never eased/smooth",
    imageryDirection: "high-contrast, often desaturated or duotone photography; collage-like treatment is welcome",
    avoid: [
      "soft-drop-shadows",
      "rounded-corners",
      "pastel-gradients",
      "subtle-anything",
      "generic-saas-cards",
    ],
    goesWellWith: ["futuristic"],
  },

  luxury: {
    key: "luxury",
    label: "Luxury",
    summary:
      "Sophisticated restraint: generous space, refined type, muted color, and interaction so subtle it barely announces itself.",
    characteristics: [
      "Generous negative space - the layout never feels crowded or eager",
      "Restrained, sophisticated typography - one serif or refined sans, used with confidence",
      "A muted, controlled palette - nothing loud or saturated",
      "Large, high-quality photography given room to breathe, rarely cropped tightly",
      "Minimal UI chrome - buttons and inputs are quiet, not competing with content",
      "Interaction is subtle: gentle fades, no bouncy or playful motion",
    ],
    typography: {
      pairingHint: "a refined high-contrast serif for display + a light-weight neutral sans for body",
      scaleHint: "elegant, unhurried scale - large display type but with generous line-height, never cramped",
    },
    colorTendency: {
      approach: "muted and dark-leaning: charcoal, deep neutrals, cream - one quiet metallic or jewel-tone accent used sparingly",
      exampleAccents: ["muted gold", "deep emerald", "burgundy", "champagne"],
    },
    layoutTendency: [
      "wide margins, large section padding - restraint reads as confidence",
      "asymmetric but calm - one clear focal point per section, not competing elements",
      "photography-led sections where type sits quietly beside or over the image",
    ],
    shapeLanguage: ["low radius or none", "thin hairline borders", "soft, long, low-opacity shadows only where needed"],
    motionPhilosophy: "barely-there - slow opacity fades, no scale/bounce, nothing that reads as playful",
    imageryDirection: "large-format, high-production photography with controlled lighting; never busy or cluttered",
    avoid: [
      "saturated-loud-accents",
      "playful-bouncy-animation",
      "cramped-spacing",
      "stock-icon-feature-list",
      "excessive-pills",
    ],
    goesWellWith: ["editorial", "swiss"],
  },

  organic: {
    key: "organic",
    label: "Organic",
    summary:
      "Warm and tactile: soft natural shapes, hand-crafted texture, and a palette drawn from materials rather than screens.",
    characteristics: [
      "Soft, rounded, sometimes irregular shapes rather than rigid rectangles",
      "Warm, natural color palette drawn from materials (clay, wood, linen) rather than digital defaults",
      "Tactile, hand-crafted details - subtle texture, hand-drawn accents, imperfect curves",
      "Composition feels grown rather than gridded - flowing rather than boxed",
      "Warm, friendly typography - rounded or humanist letterforms",
      "Imagery favors natural light, real materials, and texture over polish",
    ],
    typography: {
      pairingHint: "a warm humanist serif or rounded display + a friendly, slightly rounded sans body",
      scaleHint: "moderate, comfortable scale - nothing severe or clinical",
    },
    colorTendency: {
      approach: "warm neutrals and earth tones - terracotta, sand, sage, cream",
      exampleAccents: ["terracotta", "sage green", "warm ochre", "clay"],
    },
    layoutTendency: [
      "flowing, overlapping sections rather than strict grid boundaries",
      "blob/organic shape dividers instead of hard rules",
      "content grouped in loose clusters rather than uniform columns",
    ],
    shapeLanguage: ["generous, sometimes irregular radius", "soft borders", "soft diffused shadows for depth, not for effect"],
    motionPhilosophy: "gentle and natural - soft easing, drifting/floating motion rather than mechanical snaps",
    imageryDirection: "warm, natural-light photography of real materials/textures; hand-crafted or artisanal subjects",
    avoid: [
      "rigid-12-col-symmetry",
      "cold-clinical-palette",
      "hard-edged-brutalist-shadows",
      "corporate-stock-photography",
    ],
    goesWellWith: [],
  },

  futuristic: {
    key: "futuristic",
    label: "Futuristic",
    summary:
      "Dark, technical, and dense: glow used selectively, geometric or monospace type, and layouts that feel like an instrument panel.",
    characteristics: [
      "Dark surfaces by default - the UI feels like it's lit from within",
      "Technical, geometric, or monospace typography for accents/labels/data",
      "Glow/gradient accents used selectively to signal focus or state, not decoration everywhere",
      "Denser information layouts - data, stats, and detail are shown, not hidden behind whitespace",
      "Experimental, sometimes grid-breaking layouts with layered depth",
      "Motion is part of the identity - subtle particle/gradient shifts, not just page transitions",
    ],
    typography: {
      pairingHint: "a geometric or technical sans for display + a monospace for labels/data/accents",
      scaleHint: "confident but controlled - large headlines paired with small dense monospace detail",
    },
    colorTendency: {
      approach: "near-black base with one or two glowing accent colors used only where attention is earned",
      exampleAccents: ["electric cyan", "violet glow", "acid green", "signal magenta"],
    },
    layoutTendency: [
      "layered, depth-suggesting composition (subtle glows, gradients as light sources, not backgrounds)",
      "dense data/stat blocks laid out like an instrument panel",
      "asymmetric, sometimes diagonal or grid-breaking section structure",
    ],
    shapeLanguage: ["low radius, crisp edges", "thin glowing borders on focus states", "glow used as the 'shadow' equivalent"],
    motionPhilosophy: "purposeful and technical - smooth but noticeable transitions, glow pulses on interactive elements",
    imageryDirection: "abstract/3D-rendered or technical imagery over literal photography; dark backgrounds throughout",
    avoid: [
      "pastel-palettes",
      "serif-display-type",
      "light-airy-whitespace-heavy-layout",
      "generic-saas-purple-gradient (this style earns its glow - it shouldn't look like the cliché it's often mistaken for)",
    ],
    goesWellWith: ["brutalist"],
  },
};

/** Anti-patterns that apply regardless of chosen style - the tells the user explicitly named. */
export const GLOBAL_ANTI_PATTERNS: string[] = [
  "centered hero with a headline, subheading, and two buttons, followed by exactly three identical feature cards",
  // Sharpened: this forbids the cliche, not the hue. A flat violet gradient
  // filling a hero or a whole button is the AI-slop tell; the same hue as a
  // soft glow, a border light, or on one or two words is a deliberate choice
  // and is what the cinematic default actually asks for. Stated loosely, this
  // line contradicted the default style's own accent.
  "indigo/violet/purple as a flat gradient fill across a large surface or an entire button (as a soft glow, border light, or on one or two words it is fine)",
  "every section using the same rounded-card-with-shadow treatment",
  "uniform rounded-full pill buttons everywhere",
  "everything centered - no asymmetry anywhere on the page",
  "generic stock icon + heading + one-sentence-description feature blocks, repeated",
  "placeholder copy left in (Lorem ipsum, \"Feature One\", \"Your Company Name\")",
  "weak type hierarchy - body text and headings barely differ in size/weight",
  "decorative shadows or gradients with no functional purpose",
];

export function listStyles(): StyleDefinition[] {
  return Object.values(STYLE_LIBRARY);
}

export function getStyle(key: string): StyleDefinition | null {
  return STYLE_LIBRARY[key] ?? null;
}

/** The style used when nothing else is specified or every requested key is unrecognized. */
/*
 * The style a website gets when nobody has said otherwise.
 *
 * Was "editorial", which is a fine aesthetic and the wrong default: it asks
 * for restraint, and restraint plus a model with no further instruction
 * produces a page nobody would look at twice. "cinematic" is the only entry
 * that names what to build, so it is the one that reliably produces something
 * worth showing.
 */
export const DEFAULT_STYLE_KEY = "cinematic";
