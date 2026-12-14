/**
 * Run against a local-auth production build:
 *   npx tsx scripts/test-operator-browser.ts
 *
 * Uses throwaway data, an isolated Pixie server, and a loopback model fixture.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, unlink, rmdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright";

import { PrismaClient } from "@/generated/client";
import { launchBrowser } from "@/lib/browser";

const ownerId = "e2e-operator-owner";
const reviewerId = "e2e-operator-reviewer";
const operatorName = "Release Readiness Desk";
const projectName = "Northstar internal release";
const mission = "Review the internal release evidence, surface blockers, and draft an evidence-linked recommendation.";
const workTitle = "Assess release readiness despite a green job";
const modelId = "pixie-onboarding-fixture";
const proposals: string[] = [];
const goal = (statement: string, metric: string, target: number) => ({ statement, metric, target });

async function responseFor(request: IncomingMessage) {
  assert(request.headers.authorization === "Bearer synthetic-operator-fixture", "Expected only the synthetic browser-test credential.");
  const chunks = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const input = JSON.parse(Buffer.concat(chunks).toString()) as { model: string; messages: { content: string }[] };
  assert.equal(input.model, modelId);
  const submission = JSON.parse(input.messages.at(-1)!.content) as { mission: string; feedback?: string; draft?: { name: string } };
  assert.equal(submission.mission, mission);
  if (submission.feedback) assert.equal(submission.draft?.name, operatorName);
  proposals.push(submission.feedback ?? "initial");
  const content = submission.feedback?.includes("malformed") ? "{not valid json" : JSON.stringify({
    name: operatorName,
    mission,
    goals: [
      goal("Complete project verification runs", "verificationRuns", submission.feedback ? 12 : 4),
      goal("Review owner decisions", "reviewedRecommendations", 2),
      goal("Publish verified outcome reports", "verifiedReports", 3),
    ],
  });
  return {
    id: "chatcmpl-pixie-fixture", object: "chat.completion", created: Math.floor(Date.now() / 1000), model: modelId,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 40, completion_tokens: 80, total_tokens: 120 },
  };
}

const model = createServer(async (request, response) => {
  try {
    const payload = request.method === "POST" && request.url === "/v1/chat/completions"
      ? await responseFor(request)
      : { object: "list", data: [{ id: modelId, object: "model" }] };
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(payload));
  } catch (error) {
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: (error as Error).message } }));
  }
});

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return address.port;
}

function stop(server: ChildProcess) {
  if (server.exitCode !== null || !server.pid) return;
  if (process.platform === "win32") spawnSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else server.kill("SIGTERM");
}

async function waitForApp(url: string, server: ChildProcess) {
  for (let attempt = 0; attempt < 30; attempt++) {
    assert.equal(server.exitCode, null, "Pixie exited before it became ready.");
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (response?.ok) return;
    await sleep(500);
  }
  throw new Error("Pixie did not start on the test port.");
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const queueCard = (page: Page, title: string) => page.locator("details").filter({
  has: page.getByText(title, { exact: true }),
});

async function assign(page: Page, title: string) {
  await page.getByLabel("Assign work").fill(title);
  await button(page, "Assign").click();
}

async function main() {
  const dir = await mkdtemp(path.join(tmpdir(), "pixie-operator-browser-"));
  const file = path.join(dir, "browser.db");
  const dbUrl = `file:${file.replaceAll("\\", "/")}`;
  const db = new PrismaClient({ datasourceUrl: dbUrl });
  let server: ChildProcess | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  let pageAtFailure: Page | undefined;
  try {
    await writeFile(file, "");
    const schema = execFileSync(process.execPath, [
      "node_modules/prisma/build/index.js", "migrate", "diff", "--from-empty", "--to-schema-datamodel", "prisma/schema.prisma", "--script",
    ], { env: { ...process.env, DATABASE_URL: dbUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    for (const statement of schema.replace(/^--.*$/gm, "").split(";").map((value) => value.trim()).filter(Boolean)) {
      await db.$executeRawUnsafe(statement);
    }
    const modelUrl = `http://127.0.0.1:${await listen(model)}/v1`;
    const testPort = createServer();
    const port = await listen(testPort);
    await new Promise<void>((resolve) => testPort.close(() => resolve()));
    const root = `http://127.0.0.1:${port}`;
    const [project, reviewer] = await Promise.all([
      db.project.create({ data: { name: projectName, userId: ownerId } }),
      db.localProfile.create({ data: { name: "Risk reviewer", userId: reviewerId } }),
      db.localProfile.create({ data: { name: "Project owner", userId: ownerId } }),
    ]);
    await db.settings.createMany({
      data: [ownerId, reviewerId].map((userId) => ({
        userId, provider: "custom", baseUrl: modelUrl, apiKey: "synthetic-operator-fixture",
        reasoningModel: modelId, codingModel: modelId, utilityModel: modelId, localOnly: true,
      })),
    });
    await db.job.createMany({
      data: [
        { projectId: project.id, kind: "quality", status: "failed", finishedAt: new Date(Date.now() - 2000) },
        { projectId: project.id, kind: "quality", status: "done", finishedAt: new Date(Date.now() - 1000) },
      ],
    });
    await db.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", status: "completed", outcome: "failed", blocking: 3, completedAt: new Date() },
    });

    const start = async () => {
      server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
        windowsHide: true,
        env: {
          ...process.env, DATABASE_URL: dbUrl, NEXT_PUBLIC_PIXE_AUTH: "local", PIXE_LOCAL_USER_ID: ownerId,
          PIXE_OPERATOR_ADMIN_IDS: reviewerId, PIXE_WORKER: "inline", MODEL_PROVIDER: "custom",
          MODEL_BASE_URL: modelUrl, REASONING_MODEL: modelId, CODING_MODEL: modelId, UTILITY_MODEL: modelId,
          NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
        },
        stdio: ["ignore", "inherit", "inherit"],
      });
      await waitForApp(`${root}/operators`, server);
    };
    await start();
    browser = await launchBrowser();
    assert(browser, "Install a supported Playwright browser to run the Operator browser checks.");
    const ownerContext = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ownerContext.newPage();
    pageAtFailure = page;
    page.setDefaultTimeout(50_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
      console.error("[browser fixture]", error.message);
    });
    page.on("console", (event) => {
      if (event.type() === "error") console.error("[browser fixture console]", event.text().slice(0, 650));
    });

    await page.goto(root);
    await page.getByRole("link", { name: "Operators", exact: true }).first().click();
    await page.getByRole("link", { name: "Hire an Operator", exact: true }).click();
    await page.getByLabel("Describe the responsibility").fill(mission);
    await page.getByRole("checkbox", { name: /Draft using my configured Pixie model/ }).check();
    await button(page, "Generate specification").click();
    await page.getByText("Draft goals are ready for review.").waitFor();
    assert.equal(await page.getByLabel("Operator name").inputValue(), operatorName);
    await page.getByLabel("What should change?").fill("Set the verification target to 12 and keep the other goals.");
    await button(page, "Apply feedback").click();
    await page.getByText("Refinement applied to the draft.").waitFor();
    assert.equal(await page.getByLabel("Target", { exact: true }).first().inputValue(), "12");
    await page.getByLabel("What should change?").fill("Return a malformed response to exercise validation.");
    await button(page, "Apply feedback").click();
    await page.getByText("The configured model did not return a valid draft.", { exact: false }).waitFor();
    assert.equal(await page.getByLabel("Target", { exact: true }).first().inputValue(), "12");
    assert.equal(proposals.length, 3);
    console.log("PASS  Non-Ollama draft, structured refinement, and invalid-response recovery.");

    await button(page, "Continue").click();
    await page.getByLabel("Operator type").selectOption("enterprise");
    await page.getByLabel("Scoped project").selectOption(project.id);
    await page.getByLabel("Successor profile").selectOption(reviewerId);
    await page.getByRole("checkbox", { name: /internal project/ }).check();
    await button(page, "Continue").click();
    await button(page, "Continue").click();
    await page.getByLabel("Trigger").selectOption("event");
    await button(page, "Continue").click();
    await button(page, "Deploy in Shadow").click();
    await page.waitForURL((url) => /^\/operators\/c/.test(url.pathname));
    const operator = await db.operator.findFirstOrThrow({ where: { name: operatorName } });
    await page.getByRole("tab", { name: "Work queue", exact: true }).click();
    await assign(page, workTitle);
    const shadow = queueCard(page, workTitle);
    await shadow.getByText("Recommended", { exact: true }).waitFor();
    await shadow.locator("summary").click();
    await shadow.getByText(/HOLD — verification failed/m).waitFor();
    await shadow.getByRole("button", { name: "Agree", exact: true }).click();
    await shadow.getByText("Owner feedback: Agreed").waitFor();
    assert.equal(await db.operatorReport.count(), 0);
    console.log("PASS  Shadow flagged contradictory release evidence without publishing.");

    // Advance fixture time only. Normal users still see the 14-day guardrail.
    await db.operator.update({ where: { id: operator.id }, data: { shadowEndsAt: new Date(Date.now() - 1000) } });
    await button(page, "Activate").click();
    await page.getByText("Active", { exact: true }).waitFor();
    const activeTask = "Go/no-go for the release candidate";
    await assign(page, activeTask);
    const original = queueCard(page, activeTask);
    await original.getByRole("button", { name: "Request changes", exact: true }).click();
    const review = "Make this a concise failure triage. Lead with the failed jobs.";
    await page.getByRole("dialog").getByLabel("Reason").fill(review);
    await button(page, "Save decision").click();
    const revised = queueCard(page, `Revised: ${activeTask}`);
    await revised.getByRole("link", { name: "Previous version and review feedback" }).waitFor();
    await revised.getByText(/Failed Pixie job/).waitFor();
    assert(!((await revised.innerText()).includes(review)));

    const reviewerContext = await browser.newContext();
    await reviewerContext.addCookies([{ name: "pixe_profile", value: reviewer.id, url: root }]);
    const reviewerPage = await reviewerContext.newPage();
    await reviewerPage.goto(`${root}/operators/${operator.id}?tab=work`);
    await reviewerPage.getByRole("alert").filter({ hasText: "Operator was not found" }).waitFor();
    await reviewerContext.close();

    await db.qualityRun.create({
      data: { projectId: project.id, trigger: "manual", status: "completed", outcome: "verified", completedAt: new Date() },
    });
    await revised.getByRole("button", { name: "Approve publication", exact: true }).click();
    await revised.getByText(/^escalated$/i).waitFor();
    assert.equal(await db.operatorReport.count(), 0);
    if (!(await revised.locator("summary").evaluate((node) => (node.parentElement as HTMLDetailsElement).open))) {
      await revised.locator("summary").click();
    }
    await revised.getByRole("button", { name: "Requeue", exact: true }).click();
    const newApproval = page.locator("details").filter({
      has: page.getByRole("button", { name: "Approve publication", exact: true }),
    });
    await newApproval.getByRole("button", { name: "Approve publication", exact: true }).waitFor();
    await page.getByRole("link", { name: "All Operators", exact: true }).click();
    await page.getByRole("heading", { name: "Approval inbox", exact: true }).waitFor();
    await page.getByRole("link", { name: /Revised: Go\/no-go for the release candidate/ }).click();
    await button(page, "Approve publication").click();
    await page.getByText(/Verified by Pixie on/).waitFor();
    assert.equal(await db.operatorReport.count({ where: { verifiedAt: { not: null } } }), 1);
    console.log("PASS  Revision produced a new draft, different profile was denied, stale approval was blocked, and replanning verified one report.");

    await button(page, "Pause").click();
    await button(page, "Resume").waitFor();
    await assign(page, "Monthly goal progress across a server restart");
    const pausedTask = queueCard(page, "Monthly goal progress across a server restart");
    await pausedTask.getByText(/^queued$/i).waitFor();
    const pendingWork = await db.operatorWork.findFirstOrThrow({
      where: { operatorId: operator.id, title: "Monthly goal progress across a server restart" },
    });
    assert.equal(pendingWork.nextStep, 0);
    stop(server!);
    await once(server!, "exit");
    await start();
    await page.reload();
    await page.getByRole("tab", { name: "Work queue", exact: true }).click();
    await button(page, "Resume").click();
    await pausedTask.getByRole("button", { name: "Approve publication", exact: true }).waitFor();
    await button(page, "Pause").click();
    await button(page, "Resume").waitFor();
    await db.operatorWork.update({ where: { id: pendingWork.id }, data: { approvalUntil: new Date(Date.now() - 1000) } });
    await pausedTask.getByText(/^expired$/i).waitFor();
    assert.equal(await db.operatorReport.count(), 1);
    console.log("PASS  Paused work survived a process restart, resumed and expired without publication.");

    const finalTask = "Pending work for the emergency stop drill";
    await assign(page, finalTask);
    await queueCard(page, finalTask).getByText(/^queued$/i).waitFor();
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Mobile layout must fit the viewport.");
    const a11y = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    assert.deepEqual(a11y.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })), []);
    await button(page, "Emergency stop").click();
    await page.getByLabel("Incident reason").fill("Synthetic loss-of-control drill.");
    await button(page, "Stop Operator").click();
    await page.getByText("Stopped", { exact: true }).waitFor();
    const cancelled = await db.operatorWork.findFirstOrThrow({ where: { operatorId: operator.id, title: finalTask } });
    assert.equal(cancelled.status, "cancelled");
    await db.project.update({ where: { id: project.id }, data: { userId: reviewerId } });
    await page.getByRole("alert").filter({ hasText: "Project access was revoked" }).waitFor();
    await page.getByRole("tab", { name: "Work queue", exact: true }).click();
    await page.getByText("Restore the project grant to view scoped work.").waitFor();
    assert.equal(await page.getByText(/Verified by Pixie on/).count(), 0);
    assert.deepEqual(pageErrors, []);
    console.log("PASS  Mobile layout, accessibility smoke checks, emergency stop, and old-scope data redaction.");

    await page.goto(`${root}/operators/hire`);
    await page.getByRole("button", { name: /^Website Delivery Operator/ }).click();
    await page.getByLabel("Goal", { exact: true }).fill("Complete website preview builds");
    await page.locator("fieldset").filter({ hasText: "Monthly goals" }).locator("select").selectOption("completedWebsiteBuilds");
    await page.getByLabel("Target", { exact: true }).fill("3");
    await button(page, "Continue").click();
    await page.getByLabel("New website project").fill("Cedar Preview Workspace");
    await button(page, "Create website workspace").click();
    await page.getByRole("option", { name: "Cedar Preview Workspace", exact: true }).waitFor({ state: "attached" });
    const created = await db.project.findFirstOrThrow({ where: { name: "Cedar Preview Workspace" } });
    assert.equal(await page.getByLabel("Scoped project").inputValue(), created.id);
    assert.equal(created.userId, ownerId);
    await page.getByLabel("Successor profile").selectOption(reviewerId);
    await page.getByRole("checkbox", { name: /internal project/ }).check();
    await button(page, "Continue").click();
    assert(await page.getByRole("checkbox", { name: "Build and revise a website preview after approval" }).isChecked());
    await button(page, "Continue").click();
    await page.getByLabel("Trigger").selectOption("event");
    await button(page, "Continue").click();
    await button(page, "Deploy in Shadow").click();
    await page.waitForURL((url) => /^\/operators\/c/.test(url.pathname));
    await page.getByRole("tab", { name: "Work queue", exact: true }).click();
    await page.getByRole("checkbox", { name: "Build or revise the website preview" }).check();
    await page.getByLabel("Website brief").fill("Build a class booking preview with a form and clear confirmation.");
    await assign(page, "Create the first booking preview");
    await queueCard(page, "Create the first booking preview").getByText("Recommended", { exact: true }).waitFor();
    assert.equal(await db.job.count({ where: { projectId: created.id } }), 0);
    console.log("PASS  A new Website Operator workspace accepts a build brief and keeps it in Shadow until activation.");
  } catch (error) {
    const details = await pageAtFailure?.locator("body").innerText({ timeout: 1500 }).catch(() => "");
    if (details) console.error("Fixture page at failure", details.slice(0, 1800));
    const work = await db.operatorWork.findMany({
      select: { title: true, status: true, approvalStatus: true, reason: true, nextStep: true },
      orderBy: { createdAt: "desc" }, take: 8,
    }).catch(() => []);
    if (work.length) console.error("Fixture work at failure", work);
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server) stop(server);
    model.closeAllConnections();
    model.close();
    await db.$disconnect();
    await unlink(file).catch(() => undefined);
    await rmdir(dir).catch(() => undefined);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
