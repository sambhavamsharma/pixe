import { describe, it } from "vitest";
import prisma from "@/lib/db";

describe("watch", () => {
  it("prints the newest website project's activity", async () => {
    const p = await prisma.project.findFirst({
      where: { mode: "website", name: "Ember & Oak" },
      orderBy: { createdAt: "desc" },
      select: { id: true, liveFiles: true, liveProgress: true, liveSandboxUrl: true },
    });
    if (!p) return void console.log("no project yet");
    console.log("project:", p.id);
    console.log("progress:", p.liveProgress);
    console.log("sandboxUrl:", p.liveSandboxUrl);
    const files = p.liveFiles ? Object.keys(JSON.parse(p.liveFiles)) : [];
    console.log("files so far:", files.length, files.length ? "\n  " + files.join("\n  ") : "");
    for (const e of await prisma.activityEvent.findMany({ where: { projectId: p.id }, orderBy: { createdAt: "asc" } })) {
      console.log(`[${e.createdAt.toISOString().slice(11, 19)}] ${e.phase.padEnd(9)} ${e.label}${e.detail ? " — " + e.detail.slice(0, 160) : ""}`);
    }
  });
});
