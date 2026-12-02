import { describe, expect, it } from "vitest";

import { asksToFixChecks, summariseChecks } from "./repo-workspace";

const fail = (command: string) => ({ command, passed: false, output: "1 failing" });
const pass = (command: string) => ({ command, passed: true, output: "" });

describe("summariseChecks and checks that were failing before", () => {
  it("excuses a check that was already failing when the task is about something else", () => {
    const out = summariseChecks([pass("npm test"), fail("npm run lint")], { "npm test": true, "npm run lint": false });
    expect(out.passed).toBe(true);
    expect(out.preExisting).toBe(1);
  });

  it("does not excuse it when making the checks pass is the task (Pixe Bench, repo-feature)", () => {
    const out = summariseChecks([fail("npm test")], { "npm test": false }, { taskIsToFixChecks: true });
    expect(out.passed).toBe(false);
    expect(out.report).toMatch(/^CHECKS FAILED/);
    expect(out.report).toContain("making it pass is the task");
  });

  it("always counts a check the change broke", () => {
    expect(summariseChecks([fail("npm test")], { "npm test": true }).passed).toBe(false);
  });
});

describe("asksToFixChecks", () => {
  it("recognises requests to make checks pass", () => {
    expect(asksToFixChecks("The test in this repository fails. Fix the bug in sum.js so that npm test passes.")).toBe(true);
    expect(asksToFixChecks("Add a capitalize function to text.js, and export it, so that npm test passes.")).toBe(true);
    expect(asksToFixChecks("The build is broken on main, please fix it")).toBe(true);
    expect(asksToFixChecks("Fix the lint errors")).toBe(true);
  });

  it("leaves other requests alone", () => {
    expect(asksToFixChecks("Add a dark mode toggle to the header")).toBe(false);
    expect(asksToFixChecks("Rename the user model to account")).toBe(false);
  });
});
