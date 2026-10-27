import { createHash } from "node:crypto";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { dirSandbox, tempDir, useTempDatabase, writeTree } from "@/test/helpers";

/*
 * Pure planning rules first, then the real thing: a directory-backed sandbox,
 * a temporary database, blobs on disk, and a rollback carried out end to end.
 */

process.env.PIXE_CHECKPOINT_DIR = tempDir("blobs");

let cp: typeof import("./checkpoints");
let prisma: typeof import("./db").default;

beforeAll(async () => {
  useTempDatabase();
  cp = await import("./checkpoints");
  prisma = (await import("./db")).default;
}, 120_000);

// Local, so describe bodies can hash at collection time, before the module loads.
const h = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

describe("safeProjectPath", () => {
  it("accepts project paths and refuses escapes", () => {
    expect(cp.safeProjectPath("app/page.tsx")).toBe("app/page.tsx");
    expect(cp.safeProjectPath("/home/user/app/(site)/about/page.tsx")).toBe("app/(site)/about/page.tsx");
    expect(cp.safeProjectPath("app/[id]/page.tsx")).toBe("app/[id]/page.tsx");
    expect(cp.safeProjectPath("../etc/passwd")).toBeNull();
    expect(cp.safeProjectPath("app/../../x")).toBeNull();
    expect(cp.safeProjectPath("app/x;rm -rf ~")).toBeNull();
  });
});

describe("planRollback", () => {
  const before = { "app/page.tsx": h("v1"), "app/hero.tsx": h("hero") };

  it("puts back what the attempt changed and removes what it created", () => {
    const plan = cp.planRollback({
      before,
      touched: ["app/page.tsx", "app/new.tsx"],
      afterAttempt: { "app/page.tsx": h("v2"), "app/new.tsx": h("new") },
      current: { "app/page.tsx": h("v2"), "app/hero.tsx": h("hero"), "app/new.tsx": h("new") },
    });
    expect(plan.writes).toEqual([{ path: "app/page.tsx", hash: h("v1") }]);
    expect(plan.deletes).toEqual(["app/new.tsx"]);
    expect(plan.conflicts).toEqual([]);
  });

  it("refuses when something else changed a file after the attempt", () => {
    const plan = cp.planRollback({
      before,
      touched: ["app/page.tsx"],
      afterAttempt: { "app/page.tsx": h("v2") },
      current: { "app/page.tsx": h("someone else's edit"), "app/hero.tsx": h("hero") },
    });
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.writes).toEqual([]);
  });

  it("never touches files the attempt did not write", () => {
    const plan = cp.planRollback({
      before,
      touched: ["app/page.tsx"],
      afterAttempt: { "app/page.tsx": h("v2") },
      current: { "app/page.tsx": h("v2"), "app/hero.tsx": h("user changed this") },
    });
    expect(plan.writes.map((w) => w.path)).toEqual(["app/page.tsx"]);
    expect(plan.deletes).toEqual([]);
  });

  it("never deletes the root layout, even if the attempt created it", () => {
    const plan = cp.planRollback({
      before: {},
      touched: ["app/layout.tsx"],
      afterAttempt: { "app/layout.tsx": h("x") },
      current: { "app/layout.tsx": h("x") },
    });
    expect(plan.deletes).toEqual([]);
    expect(plan.kept).toEqual(["app/layout.tsx"]);
  });
});

describe("planRestore", () => {
  it("deletes only what Pixe wrote and keeps the user's own files", () => {
    const plan = cp.planRestore({
      target: { "app/page.tsx": h("v1") },
      current: { "app/page.tsx": h("v3"), "app/added-by-agent.tsx": h("a"), "app/my-notes.tsx": h("b") },
      pixeOwned: new Set(["app/page.tsx", "app/added-by-agent.tsx"]),
    });
    expect(plan.writes).toEqual([{ path: "app/page.tsx", hash: h("v1") }]);
    expect(plan.deletes).toEqual(["app/added-by-agent.tsx"]);
    expect(plan.kept).toEqual(["app/my-notes.tsx"]);
  });
});

describe("diffManifests and unifiedDiff", () => {
  it("names added, removed and modified files", () => {
    const d = cp.diffManifests({ a: h("1"), b: h("2"), c: h("3") }, { a: h("1"), b: h("changed"), d: h("4") });
    expect(d).toEqual({ added: ["d"], removed: ["c"], modified: ["b"], unchanged: 1 });
  });

  it("produces a unified diff", () => {
    const patch = cp.unifiedDiff("app/page.tsx", "a\nb\n", "a\nc\n");
    expect(patch).toContain("-b");
    expect(patch).toContain("+c");
  });
});

describe("checkpoints on disk", () => {
  it("snapshots a workspace, skipping dependencies, builds and generated code", async () => {
    const dir = tempDir("ws");
    await writeTree(dir, {
      "app/page.tsx": "export default function P() { return null }",
      "app/globals.css": "body{}",
      "lib/utils.ts": "export const x = 1",
      "lib/generated/prisma/client.ts": "generated",
      "node_modules/react/index.js": "dependency",
      ".next/server/x.js": "build output",
      "prisma/dev.db": "binary-ish",
      "prisma/schema.prisma": "model X { id String @id }",
      "package.json": "{}",
      "public/assets/hero.webp": "binary",
    });
    const files = await cp.readWorkspaceFiles(dirSandbox(dir));
    expect(Object.keys(files).sort()).toEqual([
      "app/globals.css",
      "app/page.tsx",
      "lib/utils.ts",
      "package.json",
      "prisma/schema.prisma",
    ]);
  });

  it("stores content once, verifies it on read, and scopes loading to the project", async () => {
    const files = { "app/page.tsx": "one", "app/a.tsx": "shared", "app/b.tsx": "shared" };
    const row = await cp.createCheckpoint({ projectId: "p1", kind: "build", label: "test", files, generation: 1 });
    expect(row.fileCount).toBe(3);

    const loaded = await cp.loadCheckpoint(row.id, "p1");
    expect(loaded?.files).toEqual(files);
    // Another project's id cannot load it.
    expect(await cp.loadCheckpoint(row.id, "p2")).toBeNull();
  });

  it("rolls back a failed repair on disk without touching unrelated files", async () => {
    const dir = tempDir("rollback");
    await writeTree(dir, {
      "app/page.tsx": "good page",
      "app/hero.tsx": "good hero",
      "package.json": "{}",
    });
    const sandbox = dirSandbox(dir);
    const before = await cp.readWorkspaceFiles(sandbox);
    const checkpoint = await cp.createCheckpoint({ projectId: "p3", kind: "pre-repair", label: "before", files: before, generation: 2 });

    // The "repair" breaks page.tsx and adds a file; meanwhile the user edits hero.tsx.
    await sandbox.files.write("app/page.tsx", "broken page");
    await sandbox.files.write("app/extra.tsx", "junk");
    await sandbox.files.write("app/hero.tsx", "user edit");

    const current = cp.manifestOf(await cp.readWorkspaceFiles(sandbox));
    const plan = cp.planRollback({
      before: cp.parseManifest(checkpoint.manifest),
      touched: ["app/page.tsx", "app/extra.tsx"],
      afterAttempt: { "app/page.tsx": h("broken page"), "app/extra.tsx": h("junk") },
      current,
    });
    const applied = await cp.applyPlan(sandbox, plan);

    expect(applied.deleted).toEqual(["app/extra.tsx"]);
    const after = await cp.readWorkspaceFiles(sandbox);
    expect(after["app/page.tsx"]).toBe("good page");
    expect(after["app/extra.tsx"]).toBeUndefined();
    expect(after["app/hero.tsx"]).toBe("user edit");
  });

  it("detects a corrupted blob instead of restoring it", async () => {
    const row = await cp.createCheckpoint({ projectId: "p4", kind: "build", label: "x", files: { "app/z.tsx": "zzz-unique-content" }, generation: 1 });
    const hash = cp.parseManifest(row.manifest)["app/z.tsx"];
    const fs = await import("node:fs/promises");
    await fs.writeFile(path.join(process.env.PIXE_CHECKPOINT_DIR!, "blobs", hash.slice(0, 2), hash), "tampered", "utf8");
    await expect(cp.loadCheckpoint(row.id, "p4")).rejects.toThrow(/corrupt/);
  });

  it("keeps liveFiles in step with a restore so the next run does not undo it", async () => {
    const project = await prisma.project.create({
      data: { name: "x", userId: "u", mode: "website", liveFiles: JSON.stringify({ "app/page.tsx": "new", "app/gone.tsx": "g" }) },
    });
    await cp.syncLiveFilesAfterRestore(project.id, { "app/page.tsx": "old", "app/restored.tsx": "r" }, ["app/gone.tsx"]);
    const row = await prisma.project.findUnique({ where: { id: project.id } });
    expect(JSON.parse(row!.liveFiles!)).toEqual({ "app/page.tsx": "old", "app/restored.tsx": "r" });
  });

  it("increments the generation atomically", async () => {
    const project = await prisma.project.create({ data: { name: "g", userId: "u", mode: "website" } });
    expect(await cp.nextGeneration(project.id)).toBe(1);
    expect(await cp.nextGeneration(project.id)).toBe(2);
    expect(await cp.currentGeneration(project.id)).toBe(2);
  });
});
