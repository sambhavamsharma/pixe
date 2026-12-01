import fs from "node:fs/promises";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { dirSandbox, tempDir, useTempDatabase, writeTree } from "@/test/helpers";
import type { CheckResult, VerificationReport } from "@/lib/verification/types";

process.env.PIXE_CHECKPOINT_DIR = tempDir("repair-blobs");

let engine: typeof import("./engine");
let policy: typeof import("./policy");
let aggregate: typeof import("@/lib/verification/aggregate");
let prisma: typeof import("@/lib/db").default;

beforeAll(async () => {
  useTempDatabase();
  engine = await import("./engine");
  policy = await import("./policy");
  aggregate = await import("@/lib/verification/aggregate");
  prisma = (await import("@/lib/db")).default;
}, 120_000);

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

const TSC_ERR = "app/page.tsx(1,1): error TS2322: Type 'string' is not assignable to type 'number'.";

/**
 * A verifier that reads the workspace the way the real one does: the page is
 * "fixed", "broken" (a type error) or "worse" (a type error AND a page that no
 * longer renders). The layout's stylesheet import is checked as itself.
 */
function fakeVerifier(dir: string) {
  return async (): Promise<VerificationReport> => {

    const page = await fs.readFile(path.join(dir, "app/page.tsx"), "utf8");
    const layout = await fs.readFile(path.join(dir, "app/layout.tsx"), "utf8").catch(() => "");
    const checks: CheckResult[] = [
      check({ id: "stylesheet-import", status: layout.includes('import "./globals.css"') ? "passed" : "failed", message: "layout lost its stylesheet" }),
      check({
        id: "typescript",
        status: page === "fixed" ? "passed" : "failed",
        message: "type error",
        evidence: page === "fixed" ? undefined : [{ kind: "command-output", text: TSC_ERR }],
      }),
      check({ id: "route:/", category: "route", route: "/", status: page === "worse" ? "failed" : "passed", message: "500" }),
    ];
    return aggregate.buildReport({ runId: "r", projectId: "p", mode: "targeted", startedAt: new Date(), checks });
  };
}

async function setup(page: string, layout = 'import "./globals.css";\nexport default function L(){}') {
  const dir = tempDir("repair-ws");
  await writeTree(dir, { "app/page.tsx": page, "app/layout.tsx": layout, "app/hero.tsx": "hero", "package.json": "{}" });
  const project = await prisma.project.create({ data: { name: "r", userId: "u", mode: "website", generation: 5 } });
  return { dir, sandbox: dirSandbox(dir), projectId: project.id };
}

describe("policy", () => {
  const report = (checks: CheckResult[]) =>
    aggregate.buildReport({ runId: "r", projectId: "p", mode: "full", startedAt: new Date(), checks });

  it("goes after blocking problems before warnings, and known fixes before the agent", () => {
    const r = report([
      check({ id: "stylesheet-import", status: "failed" }),
      check({ id: "typescript", status: "failed", evidence: [{ kind: "command-output", text: TSC_ERR }] }),
      check({ id: "a11y:/", category: "accessibility", status: "failed", severity: "warning" }),
    ]);
    const plan = policy.planNextAttempt(r, { budget: policy.DEFAULT_BUDGET, tried: new Set(), agentAvailable: true });
    expect(plan?.strategy).toBe("deterministic");
    expect(plan?.targets.map((t) => t.class)).toEqual(["stylesheet"]);

    const tried = new Set(plan!.targets.map((t) => `det:${t.key}`));
    const next = policy.planNextAttempt(r, { budget: policy.DEFAULT_BUDGET, tried, agentAvailable: true });
    expect(next?.strategy).toBe("agent");
    expect(next?.targets[0].class).toBe("stylesheet"); // blocking pool, still unfixed
    expect(next?.targets.some((t) => t.class === "accessibility")).toBe(false);
  });

  it("never plans around a check that could not run", () => {
    const r = report([check({ id: "runtime:/", status: "error", message: "no browser" })]);
    expect(policy.planNextAttempt(r, { budget: policy.DEFAULT_BUDGET, tried: new Set(), agentAvailable: true })).toBeNull();
  });

  it("stops on the budget rules, not on anyone's say-so", () => {
    const failing = report([check({ id: "typescript", status: "failed" })]);
    const base = { attempts: 0, fruitless: 0, startedAt: Date.now(), cancelled: false, conflict: false, agentUnavailable: false };
    const b = { ...policy.DEFAULT_BUDGET, maxAttempts: 3, maxFruitless: 2, timeoutMs: 1000 };
    expect(policy.shouldStop(base, failing, b)).toBeNull();
    expect(policy.shouldStop({ ...base, attempts: 3 }, failing, b)).toBe("attempts-exhausted");
    expect(policy.shouldStop({ ...base, fruitless: 2 }, failing, b)).toBe("no-progress");
    expect(policy.shouldStop({ ...base, startedAt: Date.now() - 5000 }, failing, b)).toBe("timeout");
    expect(policy.shouldStop({ ...base, cancelled: true }, failing, b)).toBe("cancelled");
    expect(policy.shouldStop(base, report([check({ id: "typescript" })]), b)).toBe("verified");
  });

  it("writes instructions from the recorded evidence", () => {
    const r = report([check({ id: "typescript", status: "failed", evidence: [{ kind: "command-output", text: TSC_ERR }] })]);
    const text = policy.repairInstructions(r.findings, 1);
    expect(text).toContain("app/page.tsx:1");
    expect(text).toContain("TS2322");
    expect(text).toContain("<repair_done>");
  });
});

describe("repair loop", () => {
  it("keeps a repair that fixes the problem and stops once verified", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    const verify = fakeVerifier(dir);
    const result = await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: null,
      agentRepair: async () => {
        await sandbox.files.write("app/page.tsx", "fixed");
        return {};
      },
    });
    expect(result.attempts.map((a) => a.outcome)).toEqual(["applied"]);
    expect(result.stopReason).toBe("verified");
    expect(result.report.outcome).toBe("verified");
    expect(await fs.readFile(path.join(dir, "app/page.tsx"), "utf8")).toBe("fixed");
  });

  it("rolls back a repair that makes things worse, keeping the last good files", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    const verify = fakeVerifier(dir);
    const result = await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: null,
      agentRepair: async () => {
        await sandbox.files.write("app/page.tsx", "worse");
        await sandbox.files.write("app/junk.tsx", "junk");
        return {};
      },
    });
    expect(result.attempts.map((a) => a.outcome)).toEqual(["reverted", "reverted"]);
    expect(result.attempts[0].rollbackReason).toMatch(/broke route:\//);
    expect(result.stopReason).toBe("no-progress");
    expect(await fs.readFile(path.join(dir, "app/page.tsx"), "utf8")).toBe("broken");
    await expect(fs.access(path.join(dir, "app/junk.tsx"))).rejects.toThrow();
    expect(await fs.readFile(path.join(dir, "app/hero.tsx"), "utf8")).toBe("hero");
  }, 30_000); // writes and restores real files; past 5 s on a loaded machine

  it("refuses to roll back over a change someone else made, and stops", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    const verify = fakeVerifier(dir);
    const result = await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify: async () => {
        const r = await verify();
        // While the repair was being verified, the user edited the same file.
        await fs.writeFile(path.join(dir, "app/page.tsx"), "the user's own edit", "utf8");
        return r;
      },
      qualityRunId: null,
      agentRepair: async () => {
        await sandbox.files.write("app/page.tsx", "worse");
        return {};
      },
    });
    expect(result.attempts.map((a) => a.outcome)).toEqual(["conflict"]);
    expect(result.stopReason).toBe("conflict");
    expect(await fs.readFile(path.join(dir, "app/page.tsx"), "utf8")).toBe("the user's own edit");
  });

  it("fixes a lost stylesheet import without involving a model", async () => {
    const { dir, sandbox, projectId } = await setup("fixed", "export default function L(){}");
    const verify = fakeVerifier(dir);
    const result = await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: null,
    });
    expect(result.attempts).toMatchObject([{ strategy: "deterministic", outcome: "applied" }]);
    expect(await fs.readFile(path.join(dir, "app/layout.tsx"), "utf8")).toContain('import "./globals.css"');
  });

  it("does not touch a workspace a newer run has taken over", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    await prisma.project.update({ where: { id: projectId }, data: { generation: 6 } });
    let called = false;
    const verify = fakeVerifier(dir);
    const result = await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: null,
      agentRepair: async () => {
        called = true;
        return {};
      },
    });
    expect(called).toBe(false);
    expect(result.stopReason).toBe("conflict");
  });

  it("stops asking a model that cannot do the job, and says so", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    const verify = fakeVerifier(dir);
    let calls = 0;
    const result = await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: null,
      agentRepair: async () => {
        calls += 1;
        return { error: "qwen2.5-coder cannot call tools", capabilityError: true };
      },
    });
    expect(calls).toBe(1);
    expect(result.attempts.map((a) => a.outcome)).toEqual(["error"]);
    expect(result.stopReason).toBe("nothing-actionable");
  });

  it("records attempts against a verification run", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    const store = await import("@/lib/quality-store");
    const runId = await store.startQualityRun(projectId, "manual", 5);
    const verify = fakeVerifier(dir);
    await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: runId,
      agentRepair: async () => {
        await sandbox.files.write("app/page.tsx", "fixed");
        return {};
      },
    });
    const rows = await prisma.repairAttempt.findMany({ where: { qualityRunId: runId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "applied", strategy: "agent", beforeBlocking: 1, afterBlocking: 0 });
    expect(JSON.parse(rows[0].filesChanged)).toEqual(["app/page.tsx"]);
    expect(rows[0].checkpointBeforeId).toBeTruthy();
  });
});

describe("repair context for a missing import", () => {
  it("names the directory an unresolvable import reaches into, alias or relative", () => {
    const f = (message: string, file = "app/customers/customers-form.tsx") => ({
      key: message,
      class: "invalid-import" as const,
      checkId: "typescript",
      message,
      file,
      blocking: true,
      repairable: true,
    });
    expect(policy.importLookupDirs([f("TS2307: Cannot find module '@/components/ui/labels' or its corresponding type declarations.")])).toEqual(["components/ui"]);
    expect(policy.importLookupDirs([f("TS2307: Cannot find module './parts/hero'")])).toEqual(["app/customers/parts"]);
    expect(policy.importLookupDirs([f("TS2307: Cannot find module '../../../etc/passwd'")])).toEqual([]);
    const text = policy.repairInstructions([f("x")], 1, ["Files in components/ui/: button.tsx, label.tsx"]);
    expect(text).toContain("label.tsx");
    expect(text).toContain("The project is the current directory");
  });

  it("hands the agent a listing of what is really there", async () => {
    const { dir, sandbox, projectId } = await setup("broken");
    await writeTree(dir, { "components/ui/label.tsx": "export {}", "components/ui/button.tsx": "export {}" });
    const tsc = [
      "app/page.tsx(1,1): error TS2307: Cannot find module '@/components/ui/labels' or its corresponding type declarations.",
      "app/page.tsx(2,1): error TS2307: Cannot find module '@/lib/helpers/format' or its corresponding type declarations.",
    ].join("\n");
    const verify = async () =>
      aggregate.buildReport({
        runId: "r",
        projectId: "p",
        mode: "targeted",
        startedAt: new Date(),
        checks: [check({ id: "typescript", status: "failed", message: "type errors", evidence: [{ kind: "command-output", text: tsc }] })],
      });
    let seen = "";
    await engine.runRepairLoop(await verify(), {
      projectId,
      generation: 5,
      sandbox,
      verify,
      qualityRunId: null,
      budget: { maxAttempts: 1 },
      agentRepair: async (instructions) => {
        seen = instructions;
        return {};
      },
    });
    expect(seen).toContain("Files in components/ui/: button.tsx, label.tsx");
    expect(seen).toContain("lib/helpers/ does not exist");
  });
});
