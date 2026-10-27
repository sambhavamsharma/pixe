/*
 * Env is passed on the command line, NOT loaded here with dotenv.
 *
 * sandbox.ts computes SANDBOX_PROVIDER at module load, and ESM hoists the
 * imports below above any statement in this file - so a dotenv.config() call
 * here runs too late and the sandbox has already decided it is talking to
 * E2B. Verified: dotenv reported injecting 17 vars and "provider: local"
 * printed correctly, and the run still failed against E2B.
 */
import { describe, it } from "vitest";
import prisma from "@/lib/db";
import { runProjectTask } from "@/agent";

describe("REAL BUILD", () => {
  it("builds a multi-page site", async () => {
    console.log("provider:", process.env.SANDBOX_PROVIDER, "| port:", process.env.SANDBOX_PORT,
      "| maxIter:", process.env.AGENT_MAX_ITER, "| planPass:", process.env.ENABLE_PLAN_PASS);

    const userId = process.env.PIXE_LOCAL_USER_ID ?? "local-user";
    const prompt =
      "Build a landing site for a small specialty coffee roaster called Ember & Oak. " +
      "It needs a home page, an About page telling the story of the two founders, " +
      "and a Contact page with a simple enquiry form. Include a footer on every page " +
      "with navigation links.";

    const project = await prisma.project.create({
      data: { name: "Ember & Oak", userId, mode: "website" },
      select: { id: true },
    });
    await prisma.message.create({
      data: { projectId: project.id, content: prompt, role: "USER", type: "RESULT" },
    });

    console.log("PROJECT_ID=" + project.id);
    const started = Date.now();
    try {
      const result = await runProjectTask({ projectId: project.id, value: prompt });
      console.log(`\nFINISHED in ${Math.round((Date.now() - started) / 1000)}s`);
      console.log("result:", JSON.stringify(result, null, 1)?.slice(0, 1200));
    } catch (e) {
      console.log(`\nTHREW after ${Math.round((Date.now() - started) / 1000)}s:`, (e as Error)?.message);
      console.log((e as Error)?.stack?.slice(0, 900));
    }

    const p = await prisma.project.findUnique({
      where: { id: project.id },
      select: { liveFiles: true, liveSandboxUrl: true },
    });
    const files = p?.liveFiles ? Object.keys(JSON.parse(p.liveFiles)) : [];
    console.log("\nfiles written:", files.length);
    for (const f of files) console.log("   ", f);
    console.log("sandboxUrl:", p?.liveSandboxUrl);
    console.log("critiqueRounds:", await prisma.critiqueRound.count({ where: { projectId: project.id } }));
    console.log("savedComponents:", await prisma.savedComponent.count({ where: { userId } }));

    console.log("\n=== ACTIVITY LOG ===");
    for (const e of await prisma.activityEvent.findMany({
      where: { projectId: project.id }, orderBy: { createdAt: "asc" },
    })) {
      console.log(`[${e.createdAt.toISOString().slice(11, 19)}] ${e.phase.padEnd(9)} ${e.label}${e.detail ? " — " + e.detail.slice(0, 180) : ""}`);
    }
  }, 3_600_000);
});
