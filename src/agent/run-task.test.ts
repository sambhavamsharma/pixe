import { describe, expect, it } from "vitest";

import { chooseRepoPhase, type RepoRouterState } from "./run-task";

/*
 * The repo router, without a model or a repository. Each phase must give up
 * after its attempt limit; before this was extracted, two branches re-selected
 * the editor with no limit and a stuck run held the loop until AGENT_MAX_ITER.
 */

const fresh = (over: Partial<RepoRouterState> = {}): RepoRouterState => ({
  summary: "",
  edits: 0,
  repoOps: 0,
  exploreTries: 0,
  planTries: 0,
  ...over,
});

/** Drive the router as the network would, counting turns until it stops. */
function turnsUntilStop(start: RepoRouterState, onEdit: (d: RepoRouterState) => void = () => {}): number {
  const d = { ...start };
  for (let turn = 1; turn <= 200; turn++) {
    const phase = chooseRepoPhase(d);
    if (phase === null) return turn - 1;
    if (phase === "explore") d.exploreTries += 1;
    if (phase === "plan") d.planTries += 1;
    if (phase === "edit") {
      d.editTries = (d.editTries ?? 0) + 1;
      onEdit(d);
    }
    if (phase === "integrate") d.integrationTries = (d.integrationTries ?? 0) + 1;
  }
  return Infinity;
}

describe("chooseRepoPhase", () => {
  it("runs the phases in order on the happy path", () => {
    expect(chooseRepoPhase(fresh())).toBe("explore");
    expect(chooseRepoPhase(fresh({ findings: "f" }))).toBe("plan");
    expect(chooseRepoPhase(fresh({ findings: "f", plan: "p" }))).toBe("edit");
    expect(
      chooseRepoPhase(fresh({ findings: "f", plan: "p", summary: "s", edits: 2, checksPassed: true })),
    ).toBe("integrate");
    expect(
      chooseRepoPhase(
        fresh({ findings: "f", plan: "p", summary: "s", edits: 2, checksPassed: true, integrationPassed: true }),
      ),
    ).toBeNull();
  });

  it("keeps editing while checks fail, within the budget", () => {
    expect(
      chooseRepoPhase(fresh({ findings: "f", plan: "p", summary: "s", edits: 1, checksPassed: false, editTries: 3 })),
    ).toBe("edit");
  });

  /*
   * The bugs. Each of these used to re-select the editor every turn, forever.
   * The bound here is the sum of the phase limits; the real budget is forty.
   */
  it("gives up on checks that never go green", () => {
    const turns = turnsUntilStop(fresh({ findings: "f", plan: "p" }), (d) => {
      d.summary = "done";
      d.edits = 1;
      d.checksPassed = false;
    });
    expect(turns).toBeLessThan(40);
  });

  it("gives up on a run that never changes anything", () => {
    // The "make a branch named fruity" case: summary claimed, nothing done.
    const turns = turnsUntilStop(fresh({ findings: "f", plan: "p" }), (d) => {
      d.summary = "done";
    });
    expect(turns).toBeLessThan(40);
  });

  it("does not ask whether an unchanged branch merges", () => {
    expect(
      chooseRepoPhase(fresh({ findings: "f", plan: "p", summary: "s", editTries: 99 })),
    ).toBeNull();
  });

  it("still checks mergeability once edits exist, even with failing checks", () => {
    // Out of edit attempts, checks red, but a real change exists: hand the
    // branch back with an honest integration report rather than nothing.
    expect(
      chooseRepoPhase(fresh({ findings: "f", plan: "p", summary: "s", edits: 3, checksPassed: false, editTries: 99 })),
    ).toBe("integrate");
  });

  it("is bounded from any starting state", () => {
    for (const checksPassed of [undefined, true, false]) {
      for (const edits of [0, 1]) {
        for (const summary of ["", "s"]) {
          const turns = turnsUntilStop(fresh({ checksPassed, edits, summary }));
          expect(turns).toBeLessThan(40);
        }
      }
    }
  });
});
