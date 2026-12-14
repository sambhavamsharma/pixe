/**
 * Who is on each mode's team: the agents, and the steps in code between them.
 *
 * The Team view (src/modules/harness/ui/team-panel.tsx) draws this, then fills
 * it in from the run's trace - which member is working, what each one cost,
 * what each check decided. Code steps are shown as members because they are:
 * the router, the claim check and the re-run check decide more about a result
 * than any one agent does, and a view of "the agents" that left them out would
 * show the wrong picture of how Pixe works.
 *
 * Ids are the names agents run under (and so appear in the trace) or the
 * `agent` a code step writes on its "gate:" trace notes. Pure, client-safe.
 */

export type MemberKind = "agent" | "code";
export type ModelRole = "reasoning" | "coding" | "utility";

export interface TeamMember {
  id: string;
  kind: MemberKind;
  label: string;
  job: string;
  modelRole?: ModelRole;
  tools?: string[];
}

export interface TeamStage {
  /** Members of a stage run one after another or take turns; stages run in order. */
  members: TeamMember[];
  phase?: string;
}

export interface TeamBranch {
  id: string;
  label: string;
  stages: TeamStage[];
}

export interface TeamRoster {
  mode: string;
  /** Before the branches (chat's router). */
  lead?: TeamStage;
  branches: TeamBranch[];
}

const a = (id: string, label: string, job: string, modelRole: ModelRole, tools: string[] = []): TeamMember => ({ id, kind: "agent", label, job, modelRole, tools });
const c = (id: string, label: string, job: string): TeamMember => ({ id, kind: "code", label, job });
const stage = (...members: TeamMember[]): TeamStage => ({ members });
const phase = (label: string, ...members: TeamMember[]): TeamStage => ({ phase: label, members });

export const ROSTERS: Record<string, TeamRoster> = {
  website: {
    mode: "website",
    branches: [
      {
        id: "build",
        label: "Build",
        stages: [
          phase("Plan", a("taste-agent", "Design direction", "Defines the site’s visual direction", "utility")),
          stage(a("planning-agent", "Planner", "Turns the request into a plan and checklist", "reasoning", ["readFile", "askUser", "updateChecklist"])),
          phase("Build", a("scaffold-agent", "Scaffold", "Builds the shared header, footer and layout", "coding", ["createOrUpdateFiles", "readFile"])),
          stage(
            a("code-agent", "Coder", "Implements pages and tracks the checklist", "coding", ["createOrUpdateFiles", "readFile", "terminal", "verifyApp", "updateChecklist", "loadSkill"]),
            a("qa-agent", "QA", "Fixes issues found by the build checks", "coding", ["createOrUpdateFiles", "readFile", "terminal", "verifyApp"]),
          ),
          stage(a("design-agent", "Designer", "Refines the visual design and layout", "reasoning", ["createOrUpdateFiles", "readFile", "verifyApp", "critiqueDesign"])),
          phase("Verify", c("quick-gate", "Quick checks", "Checks types and opens pages in a browser")),
          stage(a("visual-refinement-agent", "Visual fixer", "Fixes what the screenshot review found", "coding", ["createOrUpdateFiles", "readFile"])),
          stage(
            c("full-checks", "Full checks", "Production build, links, forms, accessibility, acceptance tests"),
            a("repair-agent", "Repair agent", "Attempts fixes for the full verification findings", "coding", ["createOrUpdateFiles", "readFile"]),
          ),
        ],
      },
    ],
  },
  repo: {
    mode: "repo",
    branches: [
      {
        id: "change",
        label: "Change",
        stages: [
          phase("Plan", a("explore-agent", "Explorer", "Reads the repository and records findings", "reasoning", ["listFiles", "searchRepo", "readFiles", "runCommand"])),
          stage(a("plan-agent", "Planner", "Plans the change and writes the checklist; may ask you one question", "reasoning", ["searchRepo", "readFiles", "askUser", "updateChecklist"])),
          phase("Build", a("edit-agent", "Editor", "Edits the code and runs the repository’s checks", "coding", ["editFile", "writeFile", "readFiles", "runCommand", "runChecks", "updateChecklist"])),
          phase("Verify", a("integration-agent", "Integrator", "Checks for merge conflicts and integration issues", "reasoning", ["verifyIntegration", "editFile", "runCommand"])),
          stage(c("integration-gate", "Merge check", "No conflict markers, nothing half-applied, merges into the base, tests still pass")),
        ],
      },
    ],
  },
  chat: {
    mode: "chat",
    lead: stage(c("router", "Router", "Chooses the team for each message, in code: your pick, or rules on 'auto'")),
    branches: [
      { id: "chat", label: "Answer", stages: [stage(a("chat-agent", "Chat", "Answers, with passages from your documents", "reasoning"))] },
      {
        id: "research",
        label: "Research",
        stages: [
          stage(a("query-planner", "Query planner", "Writes 2-4 search queries", "reasoning")),
          stage(c("search", "Search", "Wikipedia and arXiv, no key; SearXNG if configured")),
          stage(c("reader", "Reader", "Picks the passages of each source that bear on the question")),
          stage(a("research-writer", "Writer", "Answers from the sources only, citing each sentence", "reasoning")),
          stage(c("claim-check", "Claim check", "Every cited sentence must be in the source it cites")),
          stage(a("fact-reviser", "Fact reviser", "Fixes or removes sentences the check rejected - only when needed", "reasoning")),
        ],
      },
      {
        id: "data",
        label: "Analyze data",
        stages: [
          stage(a("data-analyst", "Analyst", "Explores your tables by writing and running code", "coding", ["describeData", "runCode", "finishAnalysis"])),
          stage(c("rerun-check", "Re-run check", "Runs the final script again from nothing; every figure must come from it")),
        ],
      },
      {
        id: "docs",
        label: "Write a doc",
        stages: [
          stage(a("outline-agent", "Outliner", "Plans the document's sections from your uploads", "reasoning")),
          stage(a("doc-writer", "Writer", "Writes it from your documents only, citing each sentence", "reasoning")),
          stage(c("claim-check", "Claim check", "Every cited sentence must be in the passage it cites")),
          stage(a("fact-reviser", "Fact reviser", "Fixes or removes sentences the check rejected - only when needed", "reasoning")),
        ],
      },
    ],
  },
};

export const rosterFor = (mode: string): TeamRoster => ROSTERS[mode] ?? ROSTERS.chat;

export function allMembers(r: TeamRoster): TeamMember[] {
  const seen = new Map<string, TeamMember>();
  for (const m of [...(r.lead?.members ?? []), ...r.branches.flatMap((b) => b.stages.flatMap((s) => s.members))]) seen.set(m.id, m);
  return [...seen.values()];
}

/** Agent names that also appear in traces under these ids. */
export const NETWORK_ALIASES: Record<string, string> = {
  "data-analysis": "data-analyst",
};
