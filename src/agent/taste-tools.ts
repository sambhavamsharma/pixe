import { createTool, Tool } from "@inngest/agent-kit";

import { detectCliches } from "@/lib/taste/anti-cliche";
import { toolParams } from "@/lib/tool-schema";

/**
 * The one Taste Engine retrieval function wired as a real agent-callable
 * tool, attached only to designAgent. The other 7 (src/lib/taste/retrieval.ts)
 * are consumed directly by the pre-network taste computation instead, to
 * avoid spending a router turn asking for text that can be handed to the
 * agent for free via its dynamic system prompt - see docs/taste-engine.md.
 */
export function createCritiqueDesignTool<T extends { files: Record<string, string> }>() {
  return createTool({
    name: "critiqueDesign",
    description:
      "Re-run the automated anti-cliché review against the files as they stand right now. Use this after making changes to confirm a flag actually cleared.",
    parameters: toolParams({}),
    handler: (_args, { network }: Tool.Options<T>) => {
      const flags = detectCliches(network.state.data.files ?? {});
      if (flags.length === 0) return "Clean - no automated flags remain.";
      return flags.map((f) => `[${f.severity}] ${f.description}${f.evidence ? ` (${f.evidence})` : ""}`).join("\n");
    },
  });
}
