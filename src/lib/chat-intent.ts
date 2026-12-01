/**
 * What a chat message is asking for, and so which team answers it.
 *
 * Chat mode used to be one model call. It now has four paths - an answer, a
 * researched report, a data analysis, a document written from uploads - and
 * the path is chosen in code, never by a model: either the person picked it in
 * the composer, or these rules decide on "auto". A wrong guess costs a
 * reply; a model deciding would cost a request on every message.
 *
 * Pure, so the client imports it too (the composer shows what "auto" picked).
 */

export const CHAT_INTENTS = ["auto", "chat", "research", "data", "docs"] as const;
export type ChatIntent = (typeof CHAT_INTENTS)[number];
export type ResolvedIntent = Exclude<ChatIntent, "auto">;

export const isChatIntent = (v: unknown): v is ChatIntent => typeof v === "string" && (CHAT_INTENTS as readonly string[]).includes(v);

const DATA_WORDS =
  /\b(analy[sz]e|analysis|chart|plot|graph|visuali[sz]e|average|mean|median|sum|total|count|trend|correlat\w*|distribution|group by|per (month|year|week|day|category)|top \d+|outliers?|statistic\w*|breakdown|pivot)\b/i;
const RESEARCH_WORDS =
  /^(research|look up|find (out|sources|papers)|search (for|the web)|what does the (research|literature) say)\b|\b(with (sources|citations|references)|cite (your )?sources|literature review|recent (papers|studies|research))\b/i;
const DOCS_WORDS =
  /\b(write|draft|prepare|produce|create|make|turn)\b[^.?!]{0,60}\b(brief|report|faq|summary document|one-pager|memo|white ?paper|handout|study guide|executive summary|policy|proposal)\b/i;

export interface IntentContext {
  /** Data files (csv, tsv, xlsx, json) uploaded to this project. */
  dataFiles: number;
  /** Text documents (pdf, docx, text) uploaded to this project. */
  documents: number;
  /** A data file arrived with this very message. */
  freshData: boolean;
}

export function resolveIntent(requested: ChatIntent | undefined, message: string, ctx: IntentContext): ResolvedIntent {
  if (requested && requested !== "auto") return requested;
  const m = message.trim();
  if (ctx.dataFiles > 0 && (ctx.freshData || DATA_WORDS.test(m))) return "data";
  if (ctx.documents > 0 && DOCS_WORDS.test(m)) return "docs";
  if (RESEARCH_WORDS.test(m)) return "research";
  return "chat";
}

export const INTENT_LABEL: Record<ChatIntent, string> = {
  auto: "Auto",
  chat: "Answer",
  research: "Research",
  data: "Analyze data",
  docs: "Write a doc",
};
