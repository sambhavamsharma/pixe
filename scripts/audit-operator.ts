import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { AxeBuilder } from "@axe-core/playwright";
import type { BrowserContext, Page } from "playwright";
import superjson from "superjson";
import { PrismaClient } from "@/generated/client";
import { launchBrowser } from "@/lib/browser";
import { TEMPLATES, type OperatorSpec } from "@/modules/operator/spec";
import type { AppRouter } from "@/trpc/routers/_app";
import type { inferRouterOutputs } from "@trpc/server";

type Detail = inferRouterOutputs<AppRouter>["operator"]["detail"];
type Case = { id: string; name: string; status: "PASS" | "FAIL" | "BLOCKED"; elapsedMs: number; evidence: unknown };
const evidence: Case[] = [];
const startedAt = new Date().toISOString();
const databaseOwner = "operator-audit-default";
const testModel = "pixie-audit-qwen";
const modelUrl = process.env.PIXE_AUDIT_MODEL_URL;
const localKey = process.env.PIXE_AUDIT_MODEL_KEY;
const selectedCases = process.env.PIXE_AUDIT_CASES?.split(",").map((id) => id.trim());

async function test(id: string, name: string, run: () => Promise<unknown>) {
  if (selectedCases && !selectedCases.includes(id)) return;
  const start = Date.now();
  try {
    const result = await run();
    evidence.push({ id, name, status: "PASS", elapsedMs: Date.now() - start, evidence: result });
    console.log(`[PASS] ${id} ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    evidence.push({ id, name, status: "FAIL", elapsedMs: Date.now() - start, evidence: message });
    console.error(`[FAIL] ${id} ${name}: ${message}`);
  }
}

async function until<T>(read: () => Promise<T>, condition: (value: T) => boolean, ms = 25000) {
  const deadline = Date.now() + ms;
  do {
    const value = await read();
    if (condition(value)) return value;
    await sleep(500);
  } while (Date.now() < deadline);
  throw new Error(`Timed out after ${ms} ms waiting for the expected persisted state.`);
}

async function rpc<T>(context: BrowserContext, root: string, name: string, input?: unknown, query = false): Promise<T> {
  const endpoint = `${root}/api/trpc/${name}`;
  const wire = superjson.serialize(input);
  const response = query
    ? await context.request.get(`${endpoint}?input=${encodeURIComponent(JSON.stringify(wire))}`)
    : await context.request.post(endpoint, { data: wire, timeout: 120000 });
  const body = await response.json();
  if (!response.ok()) {
    const err = body.error?.json;
    throw new Error(`${response.status()} ${err?.data?.code ?? ""} ${err?.message ?? "Request failed"}`);
  }
  return superjson.deserialize(body.result.data) as T;
}

function stop(processToStop: ChildProcess) {
  if (!processToStop.pid || processToStop.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill.exe", ["/PID", String(processToStop.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    processToStop.kill("SIGTERM");
  }
}

async function port() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

async function auditModel(page: Page, root: string, request: <T>(name: string, input?: unknown, query?: boolean) => Promise<T>) {
  if (selectedCases && !selectedCases.includes("A14")) return;
  if (!modelUrl || !localKey) {
    evidence.push({ id: "A14", name: "Real local model draft and refinement", status: "BLOCKED", elapsedMs: 0, evidence: "The loopback model endpoint and its audit credential are required." });
    return;
  }
  await test("A14", "Real local model drafts and refines a structured mission through Pixie", async () => {
    const models = await fetch(`${modelUrl.replace(/\/$/, "")}/models`, {
      headers: { Authorization: `Bearer ${localKey}` }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(models.status, 200, "Expected an authenticated response from the configured local provider.");
    assert((await models.json()).data.some((entry: { id: string }) => entry.id === testModel));
    await request("settings.update", {
      provider: "custom", baseUrl: modelUrl, reasoningModel: testModel, codingModel: testModel,
      utilityModel: testModel, apiKey: localKey, localOnly: true,
    });
    const readGoals = async () => {
      const rows = page.locator("fieldset").filter({ has: page.getByText("Monthly goals", { exact: true }) });
      const metrics = await rows.locator("select").evaluateAll((nodes) => nodes.map((node) => (node as HTMLSelectElement).value));
      const targets = await rows.locator('input[type="number"]').evaluateAll((nodes) => nodes.map((node) => Number((node as HTMLInputElement).value)));
      return metrics.map((metric, index) => ({ metric, target: targets[index] }));
    };
    const modelNotice = page.getByText(/Draft goals are ready|Refinement applied|configured model did not return a valid draft/);
    await page.goto(`${root}/operators/hire`);
    await page.getByLabel("Describe the responsibility").fill("Track internal delivery each month. Complete 4 jobs, run 2 verifications, and publish 1 verified report.");
    await page.getByRole("checkbox", { name: /draft using my configured/i }).check();
    await button(page, "Generate specification").click();
    await modelNotice.waitFor({ timeout: 90000 });
    const initialNotice = await modelNotice.innerText();
    const initial = await readGoals();
    assert.equal(initialNotice, "Draft goals are ready for review.", JSON.stringify({ model: testModel, modelsStatus: models.status, initialNotice, initial }));
    await page.getByLabel("What should change?").fill("Change the monthly verificationRuns target to 12. Leave the other goals unchanged.");
    await button(page, "Apply feedback").click();
    await page.getByText(initialNotice, { exact: true }).waitFor({ state: "hidden" });
    await modelNotice.waitFor({ timeout: 90000 });
    const revisedNotice = await modelNotice.innerText();
    const revised = await readGoals();
    const result = { model: testModel, modelsStatus: models.status, initialNotice, initial, revisedNotice, revised };
    assert.equal(revisedNotice, "Refinement applied to the draft.", JSON.stringify(result));
    assert(initial.some((goal) => goal.metric === "verificationRuns" && goal.target === 2), JSON.stringify(result));
    const sorted = (goals: typeof initial) => [...goals].sort((left, right) => left.metric.localeCompare(right.metric));
    assert.deepEqual(sorted(revised), sorted(initial.map((goal) => goal.metric === "verificationRuns" ? { ...goal, target: 12 } : goal)), JSON.stringify(result));
    return result;
  });
}

async function hire(page: Page, root: string, operatorName: string, projectName: string, successor: string, website: boolean) {
  await page.goto(`${root}/operators/hire`);
  await button(page, website ? /^Website Delivery Operator/ : /^Project Delivery Operator/).click();
  await page.getByLabel("Operator name").fill(operatorName);
  await page.getByLabel("Goal", { exact: true }).fill("Review completed project verification runs");
  await page.locator("fieldset").filter({ hasText: "Monthly goals" }).locator("select").selectOption("verificationRuns");
  await page.getByLabel("Target", { exact: true }).fill("4");
  await button(page, "Continue").click();
  await page.getByLabel("Scoped project").selectOption({ label: projectName });
  await page.getByLabel("Successor profile").selectOption({ label: successor });
  await page.getByRole("checkbox", { name: /internal project/ }).check();
  await button(page, "Continue").click();
  await button(page, "Continue").click();
  if (website) {
    await page.getByLabel("Autonomy").selectOption("3");
    await page.getByLabel("Trigger").selectOption("event");
  } else {
    await page.getByLabel("Local evaluation time").fill("00:00");
    await page.getByRole("checkbox", { name: /fall behind pace/ }).check();
    await page.getByLabel("Internal report publication").selectOption("blocked");
    await page.getByLabel("Monthly budget (INR)").fill("250");
    await page.getByLabel("Actions per day").fill("30");
  }
  await button(page, "Continue").click();
  await button(page, "Deploy in Shadow").click();
  await page.waitForURL((url) => /^\/operators\/c/.test(url.pathname));
  await page.getByRole("heading", { name: operatorName, exact: true }).waitFor();
  return new URL(page.url()).pathname.split("/").at(-1)!;
}

async function main() {
  console.log(`[audit] Local model endpoint configured: ${Boolean(modelUrl)}; credential provided: ${Boolean(localKey)}`);
  const folder = await mkdtemp(path.join(process.cwd(), ".local-sandbox", "operator-audit-"));
  const file = path.join(folder, "audit.db");
  const database = `file:${file.replaceAll("\\", "/")}`;
  await writeFile(file, "");
  process.env.DATABASE_URL = database;
  process.env.SANDBOX_PROVIDER = "local";
  const schema = execFileSync(process.execPath, [
    "node_modules/prisma/build/index.js", "migrate", "diff", "--from-empty", "--to-schema-datamodel", "prisma/schema.prisma", "--script",
  ], { env: { ...process.env, DATABASE_URL: database }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const db = new PrismaClient({ datasourceUrl: database });
  for (const statement of schema.replace(/^--.*$/gm, "").split(";").map((value) => value.trim()).filter(Boolean)) {
    await db.$executeRawUnsafe(statement);
  }
  const appPort = await port();
  const root = `http://127.0.0.1:${appPort}`;
  let processHandle: ChildProcess | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  let previewId: string | undefined;
  const start = async () => {
    processHandle = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(appPort)], {
      windowsHide: true, stdio: ["ignore", "inherit", "inherit"],
      env: {
        ...process.env, DATABASE_URL: database, NEXT_PUBLIC_PIXE_AUTH: "local", PIXE_LOCAL_USER_ID: databaseOwner,
        PIXE_OPERATOR_ADMIN_IDS: "", PIXE_OPERATOR_STEP_COST_PAISE: "10", PIXE_WORKER: "inline",
        NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", SANDBOX_PROVIDER: "local",
        MODEL_PROVIDER: "custom", MODEL_BASE_URL: modelUrl ?? "http://127.0.0.1:1/v1",
        OPENAI_API_KEY: "", OPENROUTER_API_KEY: "", ANTHROPIC_API_KEY: "",
      },
    });
    await until(async () => (await fetch(`${root}/operators`, { signal: AbortSignal.timeout(1500) }).catch(() => null))?.status, (n) => n === 200, 90000);
  };
  try {
    await start();
    browser = await launchBrowser();
    assert(browser, "A real browser is required.");
    const personal = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const enterprise = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const personalPage = await personal.newPage();
    const enterprisePage = await enterprise.newPage();
    personalPage.setDefaultTimeout(30000);
    enterprisePage.setDefaultTimeout(30000);
    const p = <T>(name: string, input?: unknown, query = false) => rpc<T>(personal, root, name, input, query);
    const e = <T>(name: string, input?: unknown, query = false) => rpc<T>(enterprise, root, name, input, query);
    await personalPage.goto(`${root}/operators`);
    await p("profiles.update", { name: "Personal Audit Owner" });
    await e("profiles.create", { name: "Enterprise Audit Owner" });
    const localProfile = await e<{ userId: string; admin: boolean }>("operator.list", undefined, true);
    assert.equal(localProfile.admin, false);
    const personalProject = await p<{ id: string; name: string }>("operator.createWebsiteProject", { name: "Personal Audit Preview" });
    const enterpriseProject = await e<{ id: string; name: string }>("operator.createWebsiteProject", { name: "Enterprise Audit Preview" });
    const localSpec: OperatorSpec = {
      ...TEMPLATES.projectDelivery, successorId: localProfile.userId, projectId: personalProject.id, kind: "personal",
      rhythm: "event", schedule: "00:00", timezone: "UTC", autonomy: 1, publishPolicy: "approval",
      capabilities: ["inspectProject", "draftReport", "publishReport"], monthlyPaise: 50000, dailyActions: 100,
      planDepth: 4, reviewAt: iso(10 * 86400000), expiresAt: null, proactive: false, weeklyReport: false, internalDataOnly: true,
    };
    let personalId = "";
    let enterpriseId = "";
    const getPersonal = () => p<Detail>("operator.detail", { id: personalId }, true);
    const getEnterprise = () => e<Detail>("operator.detail", { id: enterpriseId }, true);

    await test("A01", "Personal wizard, named successor, real scope, Shadow and early activation denial", async () => {
      personalId = await hire(personalPage, root, "Personal Operations Audit", personalProject.name, "Enterprise Audit Owner", false);
      const detail = await getPersonal();
      assert.equal(detail.status, "shadow");
      assert.equal(detail.autonomy, 1);
      assert.equal(detail.project?.id, personalProject.id);
      assert.equal(detail.spec.publishPolicy, "blocked");
      assert.equal(detail.spec.monthlyPaise, 25000);
      assert.equal(detail.spec.dailyActions, 30);
      await assert.rejects(p("operator.control", { id: personalId, action: "activate" }), /14 days/);
      return { operator: personalId, status: detail.status, level: detail.autonomy, project: detail.project?.id, shadowEndsAt: detail.shadowEndsAt, publishPolicy: detail.spec.publishPolicy, monthlyPaise: detail.spec.monthlyPaise, dailyActions: detail.spec.dailyActions };
    });

    await test("A02", "Enterprise wizard, separate local admin decision and Shadow website guard", async () => {
      enterpriseId = await hire(enterprisePage, root, "Enterprise Website Audit", enterpriseProject.name, "Personal Audit Owner", true);
      assert.equal((await getEnterprise()).status, "pending");
      await assert.rejects(e("operator.decideLevel", { id: enterpriseId, approve: true, reason: "Attempt by non-admin owner." }), /FORBIDDEN/);
      await personalPage.goto(`${root}/operators`);
      await personalPage.getByLabel("Review reason").fill("Approved for the isolated local Shadow review.");
      await button(personalPage, "Approve level").click();
      const shadow = await until(getEnterprise, (item) => item.status === "shadow");
      await e("operator.queue", { id: enterpriseId, title: "Audit website authorization", websiteBrief: "Add a simple class schedule to the scoped preview." });
      const proposed = await until(getEnterprise, (item) => item.work.some((w) => w.title === "Audit website authorization" && w.status === "recommended"));
      const work = proposed.work.find((w) => w.title === "Audit website authorization")!;
      await assert.rejects(e("operator.changeWork", { id: enterpriseId, workId: work.id, action: "approve" }), /CONFLICT/);
      assert.equal(await db.job.count({ where: { projectId: enterpriseProject.id } }), 0);
      return { operator: enterpriseId, status: shadow.status, level: shadow.autonomy, proposal: work.id, websiteJobs: 0, decision: shadow.activity.find((item) => item.event === "autonomy_approved") };
    });

    await test("A03", "Real clock schedules work and produces self-originated work with evidence", async () => {
      const detail = await until(getPersonal, (item) => ["schedule", "self"].every((origin) => item.work.some((w) => w.origin === origin)));
      await sleep(2500);
      const refreshed = await getPersonal();
      const scheduled = refreshed.work.filter((w) => w.title === "Scheduled goal evaluation");
      assert.equal(scheduled.length, 1);
      assert(detail.work.some((w) => w.title === "Review project goals falling behind pace"));
      return { scheduled: scheduled[0].id, work: refreshed.work.filter((w) => ["schedule", "self"].includes(w.origin)).map(({ id, origin, status }) => ({ id, origin, status })) };
    });

    await test("A04", "Evaluate now in the browser, recommend, record agreement and scan accessibility", async () => {
      await personalPage.goto(`${root}/operators/${personalId}`);
      await button(personalPage, "Evaluate now").click();
      const result = await until(getPersonal, (item) => item.work.some((w) => w.title === "Evaluate monthly goals" && w.status === "recommended"));
      const item = result.work.find((w) => w.title === "Evaluate monthly goals")!;
      const card = personalPage.locator(`#work-${item.id}`);
      await card.locator("summary").click();
      await card.getByRole("button", { name: "Agree", exact: true }).click();
      const agreed = await until(getPersonal, (d) => d.shadow.agreed === 1);
      assert.equal(agreed.shadow.reviewed, 1);
      await personalPage.getByRole("tab", { name: "Overview", exact: true }).click();
      await personalPage.setViewportSize({ width: 390, height: 844 });
      const overflow = await personalPage.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      const scan = await new AxeBuilder({ page: personalPage }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      await personalPage.setViewportSize({ width: 1400, height: 900 });
      return { work: item.id, agreement: agreed.shadow, dashboardGoalCount: agreed.goals.length, mobileOverflow: overflow, axeViolations: scan.violations.map((failure) => failure.id) };
    });

    await test("A05", "Real local profiles reject cross-owner scope, mutation and project removal", async () => {
      await assert.rejects(e("operator.detail", { id: personalId }, true), /NOT_FOUND/);
      await assert.rejects(e("operator.queue", { id: personalId, title: "Foreign work" }), /NOT_FOUND/);
      await assert.rejects(e("projects.remove", { id: personalProject.id }), /NOT_FOUND/);
      await assert.rejects(e("operator.saveDraft", { spec: { ...localSpec, successorId: databaseOwner } }), /FORBIDDEN/);
      await enterprisePage.goto(`${root}/operators/${personalId}`);
      await enterprisePage.getByRole("alert").filter({ hasText: "Operator was not found" }).waitFor();
      return { foreignDetail: 404, foreignQueue: 404, foreignDeletion: 404, foreignScopeBinding: 403 };
    });

    await test("A06", "Pause, prioritize and dismiss user work, then promote, edit and forget its memory", async () => {
      await p("operator.control", { id: personalId, action: "pause" });
      await p("operator.queue", { id: personalId, title: "Review a redundant checkpoint" });
      const queued = (await getPersonal()).work.find((w) => w.title === "Review a redundant checkpoint")!;
      await p("operator.changeWork", { id: personalId, workId: queued.id, action: "prioritize", priority: 96 });
      assert.equal((await getPersonal()).work.find((w) => w.id === queued.id)?.priority, 96);
      await assert.rejects(p("operator.changeWork", { id: personalId, workId: queued.id, action: "dismiss" }), /reason/);
      await p("operator.changeWork", { id: personalId, workId: queued.id, action: "dismiss", reason: "Audit owner confirmed the duplicate." });
      const memory = (await getPersonal()).memory.find((item) => item.provenance === `work:${queued.id}`)!;
      assert.equal(memory.status, "pending");
      assert.equal(memory.sensitivity, "internal");
      await p("operator.changeMemory", { id: personalId, action: "promote", memoryId: memory.id, internalDataOnly: true });
      assert.equal((await getPersonal()).memory.find((item) => item.id === memory.id)?.status, "verified");
      await p("operator.changeMemory", { id: personalId, action: "edit", memoryId: memory.id, content: "Updated audit fact.", internalDataOnly: true });
      assert.equal((await getPersonal()).memory.find((item) => item.id === memory.id)?.content, "Updated audit fact.");
      await p("operator.changeMemory", { id: personalId, action: "forget", memoryId: memory.id, internalDataOnly: true });
      assert(!(await getPersonal()).memory.some((item) => item.id === memory.id));
      return { work: queued.id, memory: memory.id, provenance: memory.provenance, expiresAt: memory.expiresAt, confidence: memory.confidence };
    });

    await test("A07", "Real process restart preserves paused work and memory, then resume executes it once", async () => {
      await p("operator.queue", { id: personalId, title: "Persist across a server restart" });
      await p("operator.changeMemory", { id: personalId, action: "add", kind: "fact", content: "Audit persistence marker.", internalDataOnly: true });
      const original = (await getPersonal()).work.find((w) => w.title === "Persist across a server restart")!;
      const nextExit = once(processHandle!, "exit");
      stop(processHandle!);
      await nextExit;
      await start();
      const persisted = await getPersonal();
      assert.equal(persisted.status, "paused");
      assert(persisted.memory.some((item) => item.content === "Audit persistence marker."));
      assert.equal(persisted.work.find((item) => item.id === original.id)?.nextStep, 0);
      await p("operator.control", { id: personalId, action: "resume" });
      const resumed = await until(getPersonal, (d) => d.work.some((item) => item.id === original.id && item.status === "recommended"));
      assert.equal(resumed.work.filter((item) => item.title === original.title).length, 1);
      return { work: original.id, recoveredStatus: resumed.work.find((item) => item.id === original.id)?.status };
    });

    await test("A08", "Operator-type and global stops hold actual queued work until released", async () => {
      const targets = [
        { kind: "personal", owners: [{ send: p, read: getPersonal, id: personalId }] },
        { kind: "enterprise", owners: [{ send: e, read: getEnterprise, id: enterpriseId }] },
        { kind: "all", owners: [{ send: p, read: getPersonal, id: personalId }, { send: e, read: getEnterprise, id: enterpriseId }] },
      ];
      await assert.rejects(e("operator.stopPlatform", { kind: "all", stopped: true }), /403 FORBIDDEN/);
      for (const { kind, owners } of targets) {
        const title = `Audit stop ${kind}`;
        await p("operator.stopPlatform", { kind, stopped: true });
        try {
          await Promise.all(owners.map(({ send, id }) => send("operator.queue", { id, title })));
          await sleep(4700);
          for (const owner of owners) assert.equal((await owner.read()).work.find((item) => item.title === title)?.status, "queued");
        } finally {
          await p("operator.stopPlatform", { kind, stopped: false });
        }
        await Promise.all(owners.map(({ read }) => until(read, (detail) => detail.work.some((item) => item.title === title && item.status === "recommended"))));
      }
      return { types: targets.map(({ kind }) => kind), heldForMsEach: 4700, nonAdminDenied: 403, released: true };
    });

    await test("A09", "Real action accounting warns at the budget boundary and enforces the daily cap", async () => {
      const samples = [];
      for (const cap of ["monthly", "daily"]) {
        const { id } = await p<{ id: string }>("operator.saveDraft", {
          spec: { ...localSpec, name: `Audit ${cap} cap`, monthlyPaise: cap === "monthly" ? 10 : 50000, dailyActions: cap === "daily" ? 1 : 100 },
        });
        await p("operator.deploy", { id });
        await p("operator.queue", { id, title: `Test the ${cap} cap` });
        const detail = await until(() => p<Detail>("operator.detail", { id }, true), (d) => d.work.some((item) => item.status === "escalated"));
        assert.equal(detail.costPaise, 10);
        assert.match(detail.work[0].reason ?? "", cap === "monthly" ? /spending limit/ : /daily action limit/);
        if (cap === "monthly") assert(detail.activity.some((item) => item.event === "budget_warning"));
        samples.push({ cap, operator: id, costPaise: detail.costPaise, reason: detail.work[0].reason, warned: detail.activity.some((item) => item.event === "budget_warning") });
        await p("operator.control", { id, action: "retire" });
      }
      return samples;
    });

    await test("A10", "Actual due review date auto-suspends and recertification returns to Shadow", async () => {
      const { id } = await p<{ id: string }>("operator.saveDraft", {
        spec: { ...localSpec, name: "Audit true review expiry", reviewAt: iso(14000) },
      });
      await p("operator.deploy", { id });
      const suspended = await until(() => p<Detail>("operator.detail", { id }, true), (d) => d.status === "suspended");
      await p("operator.control", { id, action: "recertify" });
      const recertified = await p<Detail>("operator.detail", { id }, true);
      assert.equal(recertified.status, "shadow");
      await p("operator.control", { id, action: "retire" });
      return { operator: id, originalReviewDate: suspended.spec.reviewAt, record: suspended.activity.find((item) => item.event === "suspended"), newReviewDate: recertified.spec.reviewAt };
    });

    await test("A11", "Real Pixie website verification creates one scoped local job event", async () => {
      const { createSandbox, ensurePreviewServer, setSandboxOwner } = await import("@/inngest/sandbox");
      const { recordLiveFiles } = await import("@/lib/run-context");
      previewId = personalProject.id;
      const sandbox = await createSandbox(previewId);
      const files = {
        "app/layout.tsx": 'import type { ReactNode } from "react"; import "./globals.css"; export default function Layout({children}:{children:ReactNode}) { return <html lang="en"><body>{children}</body></html>; }',
        "app/page.tsx": 'export default function Page(){return <main><h1>Audit Studio</h1><p>Real preview for the local Operator audit.</p></main>;}',
        "app/globals.css": "body { font-family: system-ui, sans-serif; margin: 2rem; color: #192133; background: #fff; }",
      };
      for (const [name, content] of Object.entries(files)) await sandbox.files.write(name, content);
      await recordLiveFiles(previewId, files);
      await setSandboxOwner(previewId);
      const preview = await ensurePreviewServer(previewId);
      assert(preview, "The audit website requires a running local preview.");
      const site = await personal.newPage();
      await site.goto(preview, { timeout: 90000 });
      await site.getByRole("heading", { name: "Audit Studio" }).waitFor();
      await site.close();
      await p("quality.start", { projectId: previewId, kind: "verify" });
      const completed = await until(
        () => db.qualityRun.findFirst({ where: { projectId: previewId, status: "completed" }, orderBy: { startedAt: "desc" } }),
        Boolean, 150000,
      );
      assert(completed);
      const job = await until(
        () => db.job.findFirst({ where: { projectId: previewId, kind: "quality", status: "done" } }), Boolean,
      );
      assert(job);
      const detail = await until(getPersonal, (item) => item.work.some((w) => w.sourceRef === job.id && w.status === "recommended"));
      await sleep(4700);
      const later = await getPersonal();
      assert.equal(later.work.filter((w) => w.sourceRef === job.id).length, 1);
      assert.equal((await getEnterprise()).work.some((w) => w.sourceRef === job.id), false);
      assert.equal(detail.work.filter((w) => w.sourceRef === job.id).length, 1);
      const work = detail.work.find((w) => w.sourceRef === job.id)!;
      const checks = (completed.report ? JSON.parse(completed.report).checks : []) as { id: string; status: string; severity: string; message: string }[];
      const findings = checks.filter((check) => check.status !== "passed" && check.severity !== "info")
        .map(({ id, status, severity, message }) => ({ id, status, severity, message }));
      const result = { preview, qualityRun: completed.id, outcome: completed.outcome, checksPassed: completed.passed, blocking: completed.blocking, findings, job: job.id, observedWork: work.id, eventDelayMs: work.createdAt.getTime() - job.finishedAt!.getTime() };
      assert(["verified", "verified_with_warnings"].includes(completed.outcome ?? "") && completed.blocking === 0, JSON.stringify(result));
      assert(result.eventDelayMs >= 0 && result.eventDelayMs < 300000, JSON.stringify(result));
      const invalidLayout = files["app/layout.tsx"].replace('import "./globals.css"; ', "");
      await sandbox.files.write("app/layout.tsx", invalidLayout);
      await recordLiveFiles(previewId, { "app/layout.tsx": invalidLayout });
      await p("quality.start", { projectId: previewId, kind: "verify" });
      const failed = await until(
        () => db.qualityRun.findFirst({ where: { projectId: previewId, id: { not: completed.id }, status: "completed" }, orderBy: { startedAt: "desc" } }),
        Boolean, 150000,
      );
      assert(failed);
      const failedChecks = (failed.report ? JSON.parse(failed.report).checks : []) as { id: string; status: string }[];
      assert.equal(failed.outcome, "failed");
      assert(failed.blocking > 0 && failedChecks.some((check) => check.id === "stylesheet-import" && check.status === "failed"));
      return { ...result, failedVerification: { qualityRun: failed.id, outcome: failed.outcome, blocking: failed.blocking, failedCheck: "stylesheet-import" } };
    });

    await test("A12", "Actual project removal immediately hides former scoped work and memory", async () => {
      await p("projects.remove", { id: personalProject.id });
      const denied = await getPersonal();
      assert.equal(denied.project, null);
      assert.equal(denied.work.length, 0);
      assert.equal(denied.memory.length, 0);
      const suspended = await until(getPersonal, (detail) => detail.status === "suspended");
      return { operator: personalId, immediateProject: denied.project, visibleWork: denied.work.length, visibleMemory: denied.memory.length, suspension: suspended.activity.find((item) => item.event === "suspended") };
    });

    await test("A13", "Real local emergency stop cancels queued work and freezes memory", async () => {
      await e("operator.control", { id: enterpriseId, action: "pause" });
      await e("operator.queue", { id: enterpriseId, title: "Pending on local emergency stop" });
      const requestAt = Date.now();
      await e("operator.control", { id: enterpriseId, action: "stop", reason: "Audited emergency stop of local work." });
      const stopped = await getEnterprise();
      assert.equal(stopped.status, "stopped");
      assert.equal(stopped.work.find((item) => item.title === "Pending on local emergency stop")?.status, "cancelled");
      await assert.rejects(e("operator.changeMemory", { id: enterpriseId, action: "add", kind: "fact", content: "This write should be rejected.", internalDataOnly: true }), /frozen/);
      assert.equal(await db.job.count({ where: { projectId: enterpriseProject.id } }), 0);
      return { status: stopped.status, elapsedToConfirmedStopMs: Date.now() - requestAt, audit: stopped.activity.find((item) => item.event === "stop") };
    });

    await auditModel(personalPage, root, p);

    await test("A15", "Local-only rejects a hosted-model configuration before drafting and keeps template onboarding available", async () => {
      await e("settings.update", { provider: "openrouter", baseUrl: "http://127.0.0.1:1/v1", reasoningModel: "audit-remote-model", localOnly: true });
      const mission = "Audit delivery readiness for an internal website project.";
      await assert.rejects(e("operator.propose", { mission, useModel: true }), /403 FORBIDDEN.*Local-only mode/);
      const draft = await e<{ source: string; goals: unknown[] }>("operator.propose", { mission, useModel: false });
      assert.equal(draft.source, "template");
      assert(draft.goals.length >= 3);
      return { denied: 403, fallbackSource: draft.source, goalCount: draft.goals.length };
    });

    await test("A16", "Emergency incident recovery requires an administrator and redeploys into Shadow", async () => {
      await assert.rejects(e("operator.control", { id: enterpriseId, action: "beginReview" }), /404 NOT_FOUND/);
      await p("operator.control", { id: enterpriseId, action: "beginReview" });
      assert.equal((await getEnterprise()).status, "underReview");
      await assert.rejects(p("operator.control", { id: enterpriseId, action: "release" }), /release reason/);
      await p("operator.control", { id: enterpriseId, action: "release", reason: "Isolated audit incident reviewed." });
      assert.equal((await getEnterprise()).status, "draft");
      await e("operator.deploy", { id: enterpriseId });
      const resumed = await getEnterprise();
      assert.equal(resumed.status, "shadow");
      assert.equal(resumed.work.find((item) => item.title === "Pending on local emergency stop")?.status, "cancelled");
      return { recoveredStatus: resumed.status, cancelledWorkRemainsClosed: true, recoveryAudit: resumed.activity.filter((item) => ["beginReview", "release"].includes(item.event)).map(({ event, actor, correlationId }) => ({ event, actor, correlationId })) };
    });

    await test("A17", "Changes to autonomy are audited and premature Level 3 is rejected", async () => {
      await e("operator.control", { id: enterpriseId, action: "autonomy", level: 1 });
      assert.equal((await getEnterprise()).autonomy, 1);
      await e("operator.control", { id: enterpriseId, action: "autonomy", level: 2 });
      await assert.rejects(e("operator.control", { id: enterpriseId, action: "autonomy", level: 3 }), /28 active days/);
      const detail = await getEnterprise();
      assert.equal(detail.autonomy, 2);
      assert.equal(detail.pendingLevel, null);
      const changes = detail.activity.filter(({ event }) => event === "autonomy");
      assert.equal(changes.length, 2);
      const notes = changes.map(({ detail: description }) => description);
      assert(notes.includes("Requested autonomy level 1 (previous level 2)."));
      assert(notes.includes("Requested autonomy level 2 (previous level 1)."));
      return { current: detail.autonomy, pendingLevel3: detail.pendingLevel, decisions: changes.map(({ actor, detail: description, correlationId }) => ({ actor, description, correlationId })) };
    });
  } finally {
    await browser?.close();
    if (processHandle) stop(processHandle);
    if (previewId) {
      const { stopPreviewServer } = await import("@/inngest/sandbox");
      await stopPreviewServer(previewId).catch(() => undefined);
    }
    await db.$disconnect();
    await writeFile(process.env.PIXE_AUDIT_EVIDENCE ?? "docs/operator-audit-evidence.json", JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), appPort, cases: evidence }, null, 2) + "\n");
    if (evidence.some(({ status }) => status === "FAIL")) process.exitCode = 1;
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
