import { beforeAll, describe, expect, it } from "vitest";

import { failedToStart } from "@/lib/child-env";
import { tempDir, useTempDatabase } from "@/test/helpers";
import type { VerifyTarget } from "@/lib/verification/context";
import type { CheckResult, VerificationReport } from "@/lib/verification/types";

/*
 * What happens when the machine cannot start processes - seen for real during
 * an end-to-end run, when every bash spawn failed with 0xC0000142 for minutes.
 * A check that could not run must say so, and nothing may treat a failed
 * listing as an empty workspace.
 */

process.env.PIXE_CHECKPOINT_DIR = tempDir("robust-blobs");

let prisma: typeof import("@/lib/db").default;
let cp: typeof import("@/lib/checkpoints");
let engine: typeof import("@/lib/repair/engine");
let aggregate: typeof import("@/lib/verification/aggregate");

beforeAll(async () => {
  useTempDatabase();
  prisma = (await import("@/lib/db")).default;
  cp = await import("@/lib/checkpoints");
  engine = await import("@/lib/repair/engine");
  aggregate = await import("@/lib/verification/aggregate");
}, 120_000);

const DLL_INIT_FAILED = 3221225794;

/** A sandbox where no process can be started. */
const deadSandbox = (files: Record<string, string> = {}) => ({
  internalPort: 3999,
  files: {
    read: async (p: string) => {
      if (p.replace(/^\/home\/user\//, "") in files) return files[p.replace(/^\/home\/user\//, "")];
      throw new Error("ENOENT");
    },
    write: async (p: string, c?: string): Promise<unknown> => void [p, c],
  },
  commands: {
    run: async () => {
      throw Object.assign(new Error(`Command exited with ${DLL_INIT_FAILED}: `), { stdout: "", stderr: "", exitCode: DLL_INIT_FAILED });
    },
  },
});

describe("failedToStart", () => {
  it("recognises 0xC0000142 with no output, signed or unsigned", () => {
    expect(failedToStart(DLL_INIT_FAILED, "", "")).toBe(true);
    expect(failedToStart(-1073741502, "", "")).toBe(true);
  });
  it("never mistakes a command that ran and failed for one that did not start", () => {
    expect(failedToStart(1, "", "")).toBe(false);
    expect(failedToStart(DLL_INIT_FAILED, "some output", "")).toBe(false);
    expect(failedToStart(0, "", "")).toBe(false);
    expect(failedToStart(null, "", "")).toBe(false);
  });
});

describe("snapshots", () => {
  it("refuse to call an unlistable workspace empty", async () => {
    await expect(cp.readWorkspaceFiles(deadSandbox())).rejects.toThrow(/Could not list the workspace/);
    const empty = { ...deadSandbox(), commands: { run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) } };
    await expect(cp.readWorkspaceFiles(empty)).rejects.toThrow(/listing was empty/);
  });
});

describe("checks whose process never started", () => {
  const target = (): VerifyTarget => ({
    projectId: "p",
    sandbox: deadSandbox({ "app/page.tsx": "export default function P(){return null}", "app/layout.tsx": 'import "./globals.css";' }),
    previewUrl: "http://localhost:3999",
    files: {},
    settleMs: 0,
  });

  it("report an error for the type check, never a pass", async () => {
    const { checkTypescript } = await import("@/lib/verification/checks-static");
    const r = await checkTypescript(target());
    expect(r.status).toBe("error");
  });

  it("report an error for the server and route checks, not a broken app", async () => {
    const { checkServer } = await import("@/lib/verification/checks-runtime");
    const r = await checkServer(target());
    expect(r.status).toBe("error");
    expect(aggregate.outcomeOf([r])).toBe("incomplete");
  });
});

describe("repair without a way back", () => {
  const failing = (): VerificationReport =>
    aggregate.buildReport({
      runId: "r",
      projectId: "p",
      mode: "full",
      startedAt: new Date(),
      checks: [
        {
          id: "typescript",
          category: "static",
          name: "tsc",
          status: "failed",
          severity: "blocking",
          message: "x",
          evidence: [{ kind: "command-output", text: "app/page.tsx(1,1): error TS2322: no." }],
          repairable: true,
          durationMs: 1,
        } satisfies CheckResult,
      ],
    });

  it("does not repair at all when the workspace cannot be snapshotted first", async () => {
    const project = await prisma.project.create({ data: { name: "r", userId: "u", mode: "website", generation: 1 } });
    let called = false;
    const result = await engine.runRepairLoop(failing(), {
      projectId: project.id,
      generation: 1,
      sandbox: deadSandbox(),
      verify: async () => failing(),
      qualityRunId: null,
      agentRepair: async () => {
        called = true;
        return {};
      },
    });
    expect(called).toBe(false);
    expect(result.stopReason).toBe("conflict");
    expect(result.attempts).toEqual([]);
  });

  it("does not guess what to undo when the after-snapshot fails", async () => {
    const project = await prisma.project.create({ data: { name: "r", userId: "u", mode: "website", generation: 1 } });
    let listings = 0;
    const flaky = {
      ...deadSandbox({ "app/page.tsx": "broken" }),
      commands: {
        run: async () => {
          listings += 1;
          // The first listing works; every one after the attempt fails.
          if (listings === 1) return { stdout: "app/page.tsx\n", stderr: "", exitCode: 0 };
          throw Object.assign(new Error("exit"), { stdout: "", stderr: "", exitCode: DLL_INIT_FAILED });
        },
      },
    };
    const writes: string[] = [];
    flaky.files.write = async (p: string) => {
      writes.push(p);
      return undefined;
    };
    const result = await engine.runRepairLoop(failing(), {
      projectId: project.id,
      generation: 1,
      sandbox: flaky,
      verify: async () => failing(),
      qualityRunId: null,
      agentRepair: async () => ({}),
    });
    expect(result.attempts.map((a) => a.outcome)).toEqual(["conflict"]);
    expect(result.attempts[0].rollbackReason).toMatch(/nothing was rolled back/);
    expect(writes).toEqual([]);
  });
});
