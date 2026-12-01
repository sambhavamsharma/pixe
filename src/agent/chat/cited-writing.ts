import { createAgent, type Message } from "@inngest/agent-kit";

import { appendTrace } from "@/lib/call-trace";
import { checkClaims, describeUnsupported, markUnverified, type ClaimReport, type ClaimSource } from "@/lib/claim-check";
import { currentProjectId, currentRunId, noteActivity } from "@/lib/run-context";
import { FACT_REVISER_PROMPT } from "@/prompt-chat-teams";

import { createRunHarness } from "../harness";

type Model = Parameters<typeof createAgent>[0]["model"];

/** The text of an agent's reply. */
export function replyText(output: Message[]): string {
  return output
    .filter((m) => m.type === "text" && m.role === "assistant")
    .map((m) => (typeof (m as { content: unknown }).content === "string" ? (m as { content: string }).content : JSON.stringify((m as { content: unknown }).content)))
    .join("")
    .trim();
}

/**
 * One call to one agent with no tools, traced under its name.
 *
 * The chat teams' writers and planners are single requests - no tool loop -
 * but they still go through the harness so the trace and the Team view know
 * which agent made which call.
 */
export async function askAgent(name: string, system: string, model: Model, input: string): Promise<string> {
  const agent = createAgent({ name, description: name, system, model });
  const projectId = currentProjectId();
  if (projectId) createRunHarness({ projectId, skills: false }).harnessAgent(agent);
  const { output } = await agent.run(input);
  return replyText(output as Message[]);
}

/**
 * Write, check every cited sentence in code, revise once, mark what is left.
 *
 * The checking is claim-check.ts; the one revision is a single request to the
 * fact reviser with the failing sentences named. Whatever still fails is kept
 * but marked "(unverified)" - the reader is told, never misled.
 */
export async function writeAndCheck(opts: {
  writer: { name: string; system: string };
  model: Model;
  input: string;
  sources: ClaimSource[];
  sourceBlock: string;
}): Promise<{ text: string; report: ClaimReport; revised: boolean }> {
  await noteActivity("code", "Writing", opts.writer.name);
  const draft = await askAgent(opts.writer.name, opts.writer.system, opts.model, opts.input);
  let text = draft;
  let report = checkClaims(text, opts.sources);
  let revised = false;
  gate(report, "first draft");

  if (report.unsupported.length) {
    await noteActivity("verify", "Some claims are not in their sources", `${report.unsupported.length} of ${report.cited} - revising`);
    const fixed = await askAgent(
      "fact-reviser",
      FACT_REVISER_PROMPT,
      opts.model,
      `Sentences the cited source does not support:\n${describeUnsupported(report)}\n\nThe sources:\n${opts.sourceBlock}\n\nThe draft:\n${text}`,
    );
    if (fixed) {
      const recheck = checkClaims(fixed, opts.sources);
      // Keep the revision only if it is no worse.
      if (recheck.unsupported.length <= report.unsupported.length) {
        text = fixed;
        report = recheck;
        revised = true;
      }
    }
    gate(report, "after revision");
  }
  await noteActivity("verify", "Claims checked", `${report.supported} of ${report.cited} cited sentences are in their sources`);
  return { text: markUnverified(text, report), report, revised };
}

function gate(report: ClaimReport, when: string): void {
  appendTrace(currentProjectId(), currentRunId(), {
    kind: "note",
    agent: "claim-check",
    label: report.unsupported.length ? "gate: claim check failed" : "gate: claim check passed",
    detail: `${when}: ${report.supported} of ${report.cited} cited sentences supported${report.uncited ? `, ${report.uncited} uncited` : ""}`,
  });
}

/** The footer every cited answer ends with: what was checked, plainly. */
export function checkFooter(report: ClaimReport, revised: boolean): string {
  if (!report.cited) return "Checked: the answer cites no sources, so nothing could be checked against them.";
  const left = report.unsupported.length;
  return (
    `Checked: ${report.supported} of ${report.cited} cited sentences were found in the source they cite` +
    (revised ? " after one revision" : "") +
    (left ? `; ${left} marked *(unverified)*.` : ".")
  );
}
