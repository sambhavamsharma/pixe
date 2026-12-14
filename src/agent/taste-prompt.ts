import { detectCliches } from "@/lib/taste/anti-cliche";
import { WEBSITE_DESIGN_BASELINE } from "@/lib/taste/design-reference";
import type { AssetManifestEntry, ClicheFlag } from "@/lib/taste/types";
import {
  APP_SPEC_INSTRUCTIONS,
  WEBSITE_BUILD_PROMPT,
  WEBSITE_BUILD_PROMPT_COMPACT,
  WEBSITE_DESIGN_PROMPT,
  WEBSITE_PLAN_PROMPT,
  WEBSITE_QA_PROMPT,
  WEBSITE_SCAFFOLD_PROMPT,
  WEBSITE_SPEC_PROMPT,
} from "@/prompt-website";

/**
 * Turns the taste computation's output into the text appended to each agent's
 * base prompt. Each agent's `system` becomes a function of network state
 * (agent-kit supports this natively - see Agent.Constructor.system in
 * @inngest/agent-kit), so this costs zero extra router turns: the brief is
 * just part of the same system prompt the agent would have gotten anyway.
 */

interface TasteState {
  designBrief?: string;
  assetNote?: string;
  /** Set for a full-stack build: what the generated backend provides, and the rules for keeping it. */
  backendNote?: string;
  files?: Record<string, string>;
}

/*
 * Last in every build prompt, after the brief: it overrides the base prompts'
 * "use local/static data" for an app whose data now lives in a real database.
 */
function backendSection(data?: TasteState): string {
  return data?.backendNote ? `\n\n${data.backendNote}` : "";
}

function briefSection(data?: TasteState): string {
  return data?.designBrief ? `\n\n${data.designBrief}` : "";
}

function assetSection(data?: TasteState): string {
  return data?.assetNote ? `\n\n${data.assetNote}` : "";
}

export function flagsSection(flags: ClicheFlag[]): string {
  if (flags.length === 0) return "";
  const lines = flags.map(
    (f) => `- [${f.severity}] ${f.description}${f.evidence ? ` (${f.evidence})` : ""}`,
  );
  return `\n\nAUTOMATED REVIEW - fix these before finishing:\n${lines.join("\n")}`;
}

export function planningPromptFor(data?: TasteState): string {
  return WEBSITE_PLAN_PROMPT + APP_SPEC_INSTRUCTIONS + WEBSITE_DESIGN_BASELINE + briefSection(data) + assetSection(data) + backendSection(data);
}

export function scaffoldPromptFor(data?: TasteState): string {
  return WEBSITE_SCAFFOLD_PROMPT + WEBSITE_DESIGN_BASELINE + briefSection(data) + assetSection(data) + backendSection(data);
}

export function codePromptFor(useCompact: boolean, data?: TasteState): string {
  const base = useCompact ? WEBSITE_BUILD_PROMPT_COMPACT : WEBSITE_BUILD_PROMPT;
  return base + WEBSITE_DESIGN_BASELINE + briefSection(data) + assetSection(data) + backendSection(data);
}

/**
 * `review: false` drops the anti-cliche findings. They are design opinions,
 * and a spec's own values are not open to them - a spec that asks for pill
 * buttons gets pill buttons.
 */
export function qaPromptFor(data?: TasteState, opts: { review?: boolean } = {}): string {
  const flags = opts.review !== false && data?.files ? detectCliches(data.files) : [];
  const designReview = opts.review === false ? "" : "\nCheck the chosen interaction on mobile, with a keyboard, and with reduced motion. Keep automated checks distinct from any visual or manual checks you could not perform.\n";
  return WEBSITE_QA_PROMPT + designReview + flagsSection(flags) + backendSection(data);
}

/** A request that is a specification: no brief, only what was downloaded for it, if anything. */
export function specPromptFor(data?: TasteState): string {
  return WEBSITE_SPEC_PROMPT + assetSection(data);
}

export function designPromptFor(data?: TasteState): string {
  const flags = data?.files ? detectCliches(data.files) : [];
  return WEBSITE_DESIGN_PROMPT + WEBSITE_DESIGN_BASELINE + briefSection(data) + flagsSection(flags) + backendSection(data);
}

/** Formats the Asset Scout's manifest into agent-facing path guidance. */
export function composeAssetNote(manifest: AssetManifestEntry[], seedWords: string[]): string {
  if (manifest.length === 0) return composePicsumFallbackNote(seedWords);

  const credits = manifest.filter((a) => a.attribution && !/^(cc0|pdm)\b/i.test(a.license ?? ""));
  const lines = [
    "Real photos of this site's subject have been downloaded into public/assets.",
    "Use them - each is listed with what it shows, so put it where that fits.",
    "Reference the EXACT path in a plain <img>; do not invent other stock URLs:",
    ...manifest.map(
      (a) => `- ${a.path} (${a.role}, ${a.width}x${a.height}): ${a.alt}`,
    ),
    "For any image none of these fits, use https://picsum.photos/seed/<word>/<w>/<h>" +
      ` with a word naming what it should show${seedWords.length ? ` (e.g. ${seedWords.slice(0, 3).join(", ")})` : ""}.`,
  ];
  if (credits.length) {
    lines.push(
      "These photos are openly licensed and their licences require credit. Add a",
      "small, quiet \"Photo credits\" line (in the footer is fine) with exactly:",
      ...credits.map((a) => `- ${a.attribution}`),
    );
  }
  return lines.join("\n");
}

/** Used when the Asset Scout found nothing for any role. */
export function composePicsumFallbackNote(seedWords: string[]): string {
  const words = seedWords.length ? seedWords : ["design", "studio"];
  return (
    `No photos were downloaded for this site. For a photo the user did not ` +
    `supply, use https://picsum.photos/seed/<word>/<w>/<h>, picking a ` +
    `different word per image from: ${words.join(", ")} (vary the word so images ` +
    `don't all look identical). Never invent an unsplash.com URL.`
  );
}
