import { describe, expect, it } from "vitest";

import { outcomeOf } from "./verification/aggregate";
import { repoChecksToResults } from "./repo-quality";

describe("repoChecksToResults", () => {
  const integration = { passed: true, report: "", mergeUntested: false };

  it("does not blame a change for a check that was already failing", () => {
    const checks = repoChecksToResults({
      outcomes: [
        { command: "pnpm test", passed: true, output: "" },
        { command: "pnpm run lint", passed: false, output: "old lint config" },
      ],
      baseline: { "pnpm run lint": false },
      integration,
      changed: { files: 2, repoOps: 0 },
    });
    expect(checks.find((c) => c.id === "repo-check:pnpm run lint")).toMatchObject({ status: "failed", severity: "warning", repairable: false });
    expect(outcomeOf(checks)).toBe("verified_with_warnings");
  });

  it("fails on a check the change broke, and on a branch that cannot merge", () => {
    const checks = repoChecksToResults({
      outcomes: [{ command: "npm test --silent", passed: false, output: "1 failing" }],
      baseline: { "npm test --silent": true },
      integration: { passed: false, report: "CONFLICT in src/a.ts", mergeUntested: false },
      changed: { files: 1, repoOps: 0 },
    });
    expect(checks.filter((c) => c.status === "failed" && c.severity === "blocking").map((c) => c.id)).toEqual([
      "repo-check:npm test --silent",
      "repo:merge",
    ]);
    expect(outcomeOf(checks)).toBe("failed");
  });

  it("is honest when nothing could be checked", () => {
    const checks = repoChecksToResults({
      outcomes: [],
      baseline: {},
      integration: { passed: true, report: "", mergeUntested: true },
      changed: { files: 1, repoOps: 0 },
    });
    expect(outcomeOf(checks)).toBe("verified_with_warnings");
    expect(checks.find((c) => c.id === "repo:merge")?.status).toBe("skipped");
  });
});
