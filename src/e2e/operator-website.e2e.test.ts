import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import prisma from "@/lib/db";
import { launchBrowser } from "@/lib/browser";
import { connectSandbox, getSandboxUrl, stopPreviewServer } from "@/inngest/sandbox";
import { operatorRouter } from "@/modules/operator/server/procedures";
import { TEMPLATES } from "@/modules/operator/spec";

type Phase = "build" | "waitlist" | "repair";
const owner = "operator-website-e2e";
const successor = "operator-website-e2e-successor";
const modelId = "operator-website-fixture";
const caller = operatorRouter.createCaller({ auth: { userId: owner } });
let projectId = "";
let operatorId = "";
let phase: Phase = "build";
let wrote = false;
let summarized = false;
let modelCalls = 0;
let stopWorker: (() => Promise<void>) | undefined;

const layout = `import type { ReactNode } from "react";
import "./globals.css";
export const metadata = { title: "Cedar Class Studio", description: "Book a small-group movement class." };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}`;
const styles = `*{box-sizing:border-box}
body{margin:0;background:#f4f3ea;color:#17281c;font-family:system-ui,sans-serif}
main{margin:auto;max-width:65rem;padding:clamp(1.25rem,7vw,6rem)}
h1{font-size:clamp(2rem,7vw,5rem);line-height:1.05;margin:.4em 0}
p{line-height:1.6}
section{margin-top:2rem;padding:1.25rem;border:1px solid #67796a;border-radius:1rem;background:#fffdf7}
button,input{font:inherit;min-height:2.75rem;padding:.5rem .75rem;border-radius:.45rem}
button{background:#214632;color:#fff;border:1px solid #214632;margin:.25rem .5rem .25rem 0;cursor:pointer}
input{display:block;border:1px solid #526c55;width:min(100%,24rem);margin:.4rem 0 1rem}
a{color:#1b512f}:focus-visible{outline:3px solid #8e3f13;outline-offset:3px}
`;

function homepage(updated: boolean) {
  return `"use client";
import { useState, type FormEvent } from "react";
export default function Cedar() {
  const [selected, setSelected] = useState("Morning Flow");
  const [confirmation, setConfirmation] = useState("");
  const waitlist = ${updated} && selected === "Evening Reset";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConfirmation(waitlist ? "You joined the waitlist for Evening Reset." : "Booking confirmed for " + selected + ".");
  }
  return <main>
    <header><p>Cedar Class Studio</p><h1>Find your next class</h1><p>Two small-group movement classes for an unhurried week.</p></header>
    <section aria-labelledby="class-heading"><h2 id="class-heading">Choose a class</h2>
      <button type="button" aria-pressed={selected === "Morning Flow"} onClick={() => { setConfirmation(""); setSelected("Morning Flow"); }}>Morning Flow</button>
      <button type="button" aria-pressed={selected === "Evening Reset"} onClick={() => { setConfirmation(""); setSelected("Evening Reset"); }}>Evening Reset</button>
    </section>
    <section aria-labelledby="booking-heading"><h2 id="booking-heading">{waitlist ? "Evening Reset is full" : "Book " + selected}</h2>
      <form onSubmit={submit}><label htmlFor="email">Email address</label><input id="email" name="email" type="email" required />
        <button type="submit">{waitlist ? "Join waitlist" : "Confirm booking"}</button>
      </form>
      <p role="status">{confirmation}</p>
      ${updated ? '<a href="/waitlist-policy">Waitlist policy</a>' : ""}
    </section>
  </main>;
}`;
}

const policy = `export default function Policy() {
  return <main><h1>Waitlist policy</h1><p>Places are offered in the order guests join the list.</p><a href="/">Back to classes</a></main>;
}`;

type ChatRequest = {
  model: string;
  tools?: { function: { name: string } }[];
};

async function fixture(request: IncomingMessage) {
  const chunks = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const input = JSON.parse(Buffer.concat(chunks).toString()) as ChatRequest;
  expect(request.headers.authorization === "Bearer synthetic-website-fixture").toBe(true);
  expect(input.model).toBe(modelId);
  const tools = input.tools?.map((tool) => tool.function.name) ?? [];
  expect(tools).not.toContain("terminal");
  modelCalls++;
  let tool: { name: string; arguments: string } | undefined;
  let content = "Cedar Class Studio preview update";
  if (tools.includes("createOrUpdateFiles") && !tools.includes("verifyApp")) {
    content = "<scaffold_ready>";
  } else if (tools.includes("verifyApp")) {
    if (!wrote) {
      wrote = true;
      const files = phase === "build" ? [
        { path: "app/layout.tsx", content: layout },
        { path: "app/globals.css", content: styles },
        { path: "app/page.tsx", content: homepage(false) },
      ] : phase === "waitlist" ? [{ path: "app/page.tsx", content: homepage(true) }]
        : [{ path: "app/waitlist-policy/page.tsx", content: policy }];
      tool = { name: "createOrUpdateFiles", arguments: JSON.stringify({ files }) };
    } else if (!summarized) {
      summarized = true;
      content = "<task_summary>Updated the Cedar Class Studio preview as requested.</task_summary>";
    } else {
      tool = { name: "verifyApp", arguments: "{}" };
    }
  }
  return {
    id: `chatcmpl-website-fixture-${modelCalls}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: modelId,
    choices: [{
      index: 0, finish_reason: tool ? "tool_calls" : "stop",
      message: {
        role: "assistant", content: tool ? null : content,
        ...(tool && { tool_calls: [{ id: `website-call-${modelCalls}`, type: "function", function: tool }] }),
      },
    }],
    usage: { prompt_tokens: 40, completion_tokens: 80, total_tokens: 120 },
  };
}

const server = createServer(async (request, response) => {
  try {
    const output = request.method === "POST" && request.url === "/v1/chat/completions"
      ? await fixture(request)
      : { object: "list", data: [{ id: modelId, object: "model" }] };
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(output));
  } catch (error) {
    console.error("[website fixture]", (error as Error).message);
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "The synthetic request contract was not met." } }));
  }
});

beforeAll(async () => {
  vi.stubEnv("ENABLE_PLAN_PASS", "false");
  vi.stubEnv("ENABLE_DESIGN_PASS", "false");
  vi.stubEnv("ENABLE_VISUAL_CRITIQUE", "false");
  vi.stubEnv("AGENT_MAX_ITER", "12");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The loopback provider fixture did not start.");
  await prisma.localProfile.createMany({ data: [{ userId: owner, name: "Cedar owner" }, { userId: successor, name: "Successor" }] });
  await prisma.settings.create({
    data: {
      userId: owner, provider: "custom", baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: "synthetic-website-fixture", reasoningModel: modelId, codingModel: modelId, utilityModel: modelId, localOnly: true,
    },
  });
  const project = await caller.createWebsiteProject({ name: "Cedar Class Studio" });
  await prisma.project.update({ where: { id: project.id }, data: { speed: "fast" } });
  projectId = project.id;
  const { id } = await caller.saveDraft({
    spec: {
      ...TEMPLATES.websiteDelivery, successorId: successor, projectId, kind: "enterprise", autonomy: 2,
      capabilities: ["inspectProject", "draftReport", "buildWebsite"], rhythm: "event", schedule: "00:00",
      timezone: "UTC", publishPolicy: "blocked", monthlyPaise: 100000, dailyActions: 80, planDepth: 4,
      reviewAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), expiresAt: null,
      proactive: true, weeklyReport: false, internalDataOnly: true,
    },
  });
  operatorId = id;
  await caller.deploy({ id });
  const { startJobConsumer } = await import("@/worker/consumer");
  stopWorker = startJobConsumer({ mode: "inline" }).stop;
}, 30_000);

afterAll(async () => {
  await stopWorker?.();
  if (projectId) await stopPreviewServer(projectId).catch(() => undefined);
  server.closeAllConnections();
  server.close();
  await prisma.$disconnect();
  vi.unstubAllEnvs();
});

const work = (title: string) => prisma.operatorWork.findFirstOrThrow({ where: { operatorId, title }, orderBy: { createdAt: "desc" } });
const websiteJobs = () => prisma.job.count({ where: { projectId, kind: "operator-website" } });

async function waitForWork(title: string, status: string, timeout = 180_000) {
  return vi.waitFor(async () => {
    const item = await work(title);
    if (item.status === "escalated" && status === "verified") throw new Error(`${title}: ${item.reason} ${item.draft ?? ""}`);
    expect(item.status).toBe(status);
    return item;
  }, { timeout, interval: 400 });
}

async function approve(title: string, target: Phase) {
  phase = target;
  wrote = false;
  summarized = false;
  const item = await waitForWork(title, "awaiting", 20_000);
  await caller.changeWork({ id: operatorId, workId: item.id, action: "approve" });
  const result = await waitForWork(title, "verified");
  console.log("[operator website]", result.title, result.draft);
  return result;
}

describe("Operator website delivery with the Pixie worker and a real browser preview", () => {
  it("builds, revises, and proposes a fresh approval for a verification regression", async () => {
    const title = "Build Cedar Class Studio";
    const brief = "Build a static browser-only class site with Morning Flow and Evening Reset. Let a visitor choose a class and confirm it with an email form.";
    await caller.queue({ id: operatorId, title, websiteBrief: brief });
    const shadow = await waitForWork(title, "recommended", 15_000);
    expect(await websiteJobs()).toBe(0);
    await caller.changeWork({ id: operatorId, workId: shadow.id, action: "agree" });
    // Advance the Shadow window in the isolated acceptance database.
    await prisma.operator.update({ where: { id: operatorId }, data: { shadowEndsAt: new Date(Date.now() - 1000) } });
    await caller.control({ id: operatorId, action: "activate" });
    await caller.changeWork({ id: operatorId, workId: shadow.id, action: "retry" });
    await waitForWork(title, "awaiting", 15_000);
    expect(await websiteJobs()).toBe(0);
    await approve(title, "build");

    const browser = await launchBrowser();
    expect(browser, "A real Chromium browser is required for this acceptance test.").toBeTruthy();
    try {
      const page = await browser!.newPage({ viewport: { width: 390, height: 844 } });
      const preview = getSandboxUrl(await connectSandbox(`local:${projectId}`, projectId));
      await page.goto(preview);
      await page.getByRole("button", { name: "Morning Flow", exact: true }).click();
      await page.getByLabel("Email address").fill("guest@example.test");
      await page.getByRole("button", { name: "Confirm booking", exact: true }).click();
      await page.getByRole("status").getByText("Booking confirmed for Morning Flow.").waitFor();

      const change = "Add a waitlist for Evening Reset";
      await caller.queue({ id: operatorId, title: change, websiteBrief: "Show Evening Reset as full and let the visitor join a waitlist. Keep Morning Flow booking working. Link to the waitlist policy." });
      const revision = await approve(change, "waitlist");
      expect(revision.draft).toContain("links:/");
      await page.goto(preview);
      await page.getByRole("button", { name: "Evening Reset", exact: true }).click();
      await page.getByLabel("Email address").fill("guest@example.test");
      await page.getByRole("button", { name: "Join waitlist", exact: true }).click();
      await page.getByRole("status").getByText("You joined the waitlist for Evening Reset.").waitFor();
      expect((await page.request.get(new URL("/waitlist-policy", preview).href)).status()).toBe(404);

      const repairTitle = "Proposed repair for failed website checks";
      const repair = await waitForWork(repairTitle, "awaiting", 15_000);
      expect(repair.origin).toBe("self");
      expect(repair.websiteBrief).toContain("links:/");
      expect(await websiteJobs()).toBe(2);
      await approve(repairTitle, "repair");
      expect((await page.request.get(new URL("/waitlist-policy", preview).href)).status()).toBe(200);
      await page.goto(preview);
      await page.getByRole("button", { name: "Evening Reset", exact: true }).click();
      await page.getByRole("link", { name: "Waitlist policy", exact: true }).click();
      await page.getByRole("heading", { name: "Waitlist policy", exact: true }).waitFor();
      expect(await websiteJobs()).toBe(3);
      expect(await prisma.operatorWork.count({ where: { operatorId, title: repairTitle } })).toBe(1);
      expect(modelCalls).toBeGreaterThan(0);
    } finally {
      await browser?.close();
    }
  }, 570_000);
});
