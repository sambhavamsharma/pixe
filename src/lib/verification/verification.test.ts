import { describe, expect, it } from "vitest";

import {
  buildReport,
  compareChecks,
  mergeChecks,
  outcomeOf,
  summarize,
  truncateEvidence,
} from "./aggregate";
import { classifyChecks, parseBuildLog, parseTscOutput } from "./classify";
import type { CheckResult } from "./types";

const check = (over: Partial<CheckResult> & Pick<CheckResult, "id">): CheckResult => ({
  category: "static",
  name: over.id,
  status: "passed",
  severity: "blocking",
  message: "",
  repairable: true,
  durationMs: 1,
  ...over,
});

describe("outcomeOf", () => {
  it("is verified only when every blocking and warning check passed", () => {
    expect(
      outcomeOf([check({ id: "a" }), check({ id: "b", severity: "warning" })]),
    ).toBe("verified");
  });

  it("fails on a blocking failure even when everything else passed", () => {
    expect(
      outcomeOf([check({ id: "a" }), check({ id: "b", status: "failed" })]),
    ).toBe("failed");
  });

  it("treats a blocking check that could not run as unknown, not as passed", () => {
    expect(outcomeOf([check({ id: "a" }), check({ id: "b", status: "error" })])).toBe(
      "incomplete",
    );
    expect(
      outcomeOf([check({ id: "a" }), check({ id: "b", status: "skipped", skippedReason: "no browser" })]),
    ).toBe("incomplete");
  });

  it("keeps a warning-level failure from reading as a clean pass", () => {
    expect(
      outcomeOf([check({ id: "a" }), check({ id: "b", severity: "warning", status: "failed" })]),
    ).toBe("verified_with_warnings");
    expect(
      outcomeOf([check({ id: "a" }), check({ id: "b", severity: "warning", status: "skipped" })]),
    ).toBe("verified_with_warnings");
  });

  it("ignores info-level results", () => {
    expect(
      outcomeOf([check({ id: "a" }), check({ id: "v", severity: "info", status: "skipped" })]),
    ).toBe("verified");
  });

  it("never calls an empty or all-skipped run verified", () => {
    expect(outcomeOf([])).toBe("incomplete");
    expect(outcomeOf([check({ id: "v", severity: "info", status: "skipped" })])).toBe("incomplete");
  });
});

describe("summarize", () => {
  it("counts statuses and what counts against the build", () => {
    const s = summarize([
      check({ id: "a" }),
      check({ id: "b", status: "failed" }),
      check({ id: "c", status: "error", severity: "warning" }),
      check({ id: "d", status: "skipped", severity: "info" }),
    ]);
    expect(s).toEqual({ total: 4, passed: 1, failed: 1, skipped: 1, error: 1, blocking: 1, warnings: 1 });
  });
});

describe("buildReport", () => {
  it("bounds evidence so a huge log cannot bloat the stored report", () => {
    const report = buildReport({
      runId: "r",
      projectId: "p",
      mode: "full",
      startedAt: new Date(0),
      checks: [check({ id: "build", status: "failed", evidence: [{ kind: "log", text: "x".repeat(50_000) }] })],
    });
    expect(report.checks[0].evidence?.[0].text.length).toBeLessThan(4_100);
    expect(report.schemaVersion).toBe(1);
    expect(report.blocking).toEqual(["build"]);
    expect(report.outcome).toBe("failed");
  });

  it("keeps both ends of truncated evidence, where errors usually are", () => {
    const text = "START" + "-".repeat(10_000) + "THE ERROR";
    const out = truncateEvidence(text, 1_000);
    expect(out.startsWith("START")).toBe(true);
    expect(out.endsWith("THE ERROR")).toBe(true);
  });
});

describe("classification", () => {
  it("tells a missing package from a missing local file in tsc output", () => {
    const c = check({ id: "typescript", status: "failed" });
    const findings = parseTscOutput(
      c,
      [
        "app/page.tsx(3,22): error TS2307: Cannot find module './hero' or its corresponding type declarations.",
        "app/page.tsx(4,20): error TS2307: Cannot find module 'react-confetti' or its corresponding type declarations.",
        "app/about/page.tsx(10,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      ].join("\n"),
    );
    expect(findings.map((f) => f.class)).toEqual(["invalid-import", "missing-dependency", "typescript"]);
    expect(findings[2]).toMatchObject({ file: "app/about/page.tsx", line: 10 });
  });

  it("reads unresolved modules out of a dev-server log", () => {
    const c = check({ id: "route:/", status: "failed", route: "/" });
    const found = parseBuildLog(
      c,
      "⨯ ./app/page.tsx:2:1\nModule not found: Can't resolve 'framer-motion'\n",
    );
    expect(found[0]).toMatchObject({ class: "missing-dependency", file: "app/page.tsx", line: 2 });
  });

  it("classifies a check that could not run as infrastructure, not as an app bug", () => {
    const [f] = classifyChecks([check({ id: "runtime:/", status: "error", message: "no browser" })]);
    expect(f.class).toBe("infrastructure");
  });

  it("names browser-side failures by what failed", () => {
    const findings = classifyChecks([
      check({ id: "runtime:/", status: "failed", category: "browser", message: "TypeError: x is undefined" }),
      check({
        id: "requests:/",
        status: "failed",
        severity: "warning",
        message: "1 request failed",
        evidence: [{ kind: "http", text: "404 http://localhost:3100/assets/hero.webp" }],
      }),
      check({ id: "links:/", status: "failed", severity: "warning", message: "/pricing returned 404" }),
    ]);
    expect(findings.map((f) => f.class)).toEqual(["runtime-exception", "missing-asset", "broken-link"]);
    expect(findings[1].blocking).toBe(false);
  });

  it("collapses one root cause seen by several checks into one finding", () => {
    const tsc = "app/page.tsx(3,22): error TS2307: Cannot find module './hero' or its corresponding type declarations.";
    const findings = classifyChecks([
      check({ id: "typescript", status: "failed", evidence: [{ kind: "command-output", text: tsc }] }),
      check({ id: "typescript", status: "failed", evidence: [{ kind: "command-output", text: tsc }] }),
    ]);
    expect(findings).toHaveLength(1);
  });
});

describe("compareChecks", () => {
  const before = [
    check({ id: "typescript", status: "failed" }),
    check({ id: "route:/", status: "passed" }),
    check({ id: "route:/about", status: "failed" }),
  ];

  it("calls a fix with nothing new broken an improvement", () => {
    const after = [
      check({ id: "typescript", status: "passed" }),
      check({ id: "route:/", status: "passed" }),
      check({ id: "route:/about", status: "failed" }),
    ];
    const c = compareChecks(before, after);
    expect(c).toMatchObject({ fixed: ["typescript"], introduced: [], improved: true, regressed: false });
  });

  it("calls a fix that breaks something that worked a regression", () => {
    const after = [
      check({ id: "typescript", status: "passed" }),
      check({ id: "route:/", status: "failed" }),
      check({ id: "route:/about", status: "passed" }),
    ];
    const c = compareChecks(before, after);
    expect(c.regressed).toBe(true);
    expect(c.improved).toBe(false);
    expect(c.introduced).toEqual(["route:/"]);
  });

  it("does not call an unchanged result an improvement", () => {
    expect(compareChecks(before, before).improved).toBe(false);
  });

  it("counts fewer errors in the same check as progress", () => {
    const err = (n: number) =>
      Array.from({ length: n }, (_, i) => `app/page.tsx(${i + 1},1): error TS2322: Type 'a' is not assignable to type 'b${i}'.`).join("\n");
    const b = [check({ id: "typescript", status: "failed", evidence: [{ kind: "command-output", text: err(5) }] })];
    const a = [check({ id: "typescript", status: "failed", evidence: [{ kind: "command-output", text: err(1) }] })];
    expect(compareChecks(b, a).improved).toBe(true);
  });

  it("calls new type errors in an already-failing type check a regression, even when routes were fixed", () => {
    // The e2e case: the repair agent rewrote a form, the routes rendered again,
    // and the file it wrote no longer type-checked.
    const tsc = (lines: string[]) => [{ kind: "command-output" as const, text: lines.join("\n") }];
    const b = [
      check({ id: "typescript", status: "failed", evidence: tsc(["app/customers/customers-form.tsx(8,23): error TS2307: Cannot find module '@/components/ui/labels' or its corresponding type declarations."]) }),
      check({ id: "route:/", category: "route", status: "failed" }),
      check({ id: "route:/register", category: "route", status: "failed" }),
    ];
    const a = [
      check({ id: "typescript", status: "failed", evidence: tsc(["app/customers/customers-form.tsx(63,9): error TS2488: Type 'boolean' must have a '[Symbol.iterator]()' method that returns an iterator."]) }),
      check({ id: "route:/", category: "route", status: "passed" }),
      check({ id: "route:/register", category: "route", status: "passed" }),
    ];
    const c = compareChecks(b, a);
    expect(c.regressed).toBe(true);
    expect(c.improved).toBe(false);
    expect(c.introduced[0]).toMatch(/^typescript \(new: app\/customers\/customers-form\.tsx TS2488/);
  });

  it("does not call a type error that only moved lines new", () => {
    const at = (line: number) => [{ kind: "command-output" as const, text: `app/page.tsx(${line},1): error TS2322: Type 'a' is not assignable to type 'b'.` }];
    const b = [check({ id: "typescript", status: "failed", evidence: at(5) }), check({ id: "route:/", category: "route", status: "failed" })];
    const a = [check({ id: "typescript", status: "failed", evidence: at(9) }), check({ id: "route:/", category: "route", status: "passed" })];
    expect(compareChecks(b, a)).toMatchObject({ regressed: false, improved: true, fixed: ["route:/"] });
  });

  it("treats a blocking check that stopped running as a regression, not a fix", () => {
    const after = [
      check({ id: "typescript", status: "passed" }),
      check({ id: "route:/", status: "error", message: "server died" }),
      check({ id: "route:/about", status: "failed" }),
    ];
    expect(compareChecks(before, after).regressed).toBe(true);
  });
});

describe("mergeChecks", () => {
  it("overlays re-run results and keeps the rest", () => {
    const merged = mergeChecks(
      [check({ id: "a", status: "failed" }), check({ id: "b" })],
      [check({ id: "a" }), check({ id: "c" })],
    );
    expect(merged.map((c) => `${c.id}:${c.status}`)).toEqual(["a:passed", "b:passed", "c:passed"]);
  });
});

describe("parseJsonc", () => {
  it("keeps comment-like text inside strings, such as tsconfig's path alias", async () => {
    const { parseJsonc } = await import("./checks-static");
    const tsconfig = `{
      // a comment
      "compilerOptions": {
        /* block */
        "paths": { "@/*": ["./*"] },
        "x": "a // not a comment",
      },
    }`;
    expect(parseJsonc(tsconfig)).toEqual({ compilerOptions: { paths: { "@/*": ["./*"] }, x: "a // not a comment" } });
  });
});
