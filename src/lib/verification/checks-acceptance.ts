import { randomBytes } from "node:crypto";

import type { APIRequestContext, BrowserContext, Page } from "playwright";

import type { EntitySpec, FieldSpec } from "@/lib/app-spec/schema";
import { launchBrowser } from "@/lib/browser";
import {
  confirmDeleteButtonLabel,
  createButtonLabel,
  deleteButtonLabel,
  displayField,
  entityPaths,
  invalidFieldValue,
  rowTestId,
  sampleFieldValue,
  saveButtonLabel,
  searchLabel,
} from "@/lib/fullstack/conventions";

import type { VerifyTarget } from "./context";
import type { CheckResult } from "./types";

/**
 * Feature acceptance tests for a full-stack app, derived from its spec.
 *
 * These are the checks that answer "does it work", as opposed to "does it
 * load": a record created through the form must be there after a refresh, an
 * edit must stick, an invalid value must be refused by the server and not only
 * by the browser, a deleted record must be gone, and - when the app has
 * accounts - a page must refuse a visitor who is not signed in and one user
 * must not be able to read another's records by guessing an id.
 *
 * Each step depends on the one before it (there is nothing to edit if nothing
 * was created), so a failure skips what follows with that reason rather than
 * piling up failures that all mean the same thing.
 */

const STEP_TIMEOUT_MS = 45_000;

type Step = { status: CheckResult["status"]; message: string; evidence?: string };

interface Ctx {
  target: VerifyTarget;
  page: Page;
  request: APIRequestContext;
  pageErrors: string[];
  tag: string;
}

const url = (target: VerifyTarget, path: string) => new URL(path, target.previewUrl).href;

function result(id: string, name: string, step: Step, started: number, severity: CheckResult["severity"] = "blocking"): CheckResult {
  return {
    id,
    category: "functional",
    name,
    status: step.status,
    severity,
    message: step.message,
    ...(step.evidence ? { evidence: [{ kind: "browser" as const, text: step.evidence }] } : {}),
    repairable: step.status === "failed",
    durationMs: Date.now() - started,
  };
}

async function fillField(page: Page, field: FieldSpec, value: string): Promise<void> {
  const control = page.getByLabel(field.label, { exact: true });
  if (field.type === "boolean") {
    if (value === "true") await control.check();
    else await control.uncheck();
  } else if (field.type === "enum") {
    await control.selectOption(value);
  } else {
    await control.fill(value);
  }
}

/** Runs one step, catching anything it throws as a failure with the evidence. */
/*
 * What a dev server does for a few seconds while it recompiles after files
 * changed: a navigation that takes longer than the timeout, or a half-written
 * chunk that throws a parse error in the browser. Not the app's behaviour.
 */
const TRANSIENT_DEV = /Timeout \d+ms exceeded|Invalid or unexpected token|Unexpected token '<'|ChunkLoadError|Loading chunk \S+ failed/;

/**
 * Runs a step, retrying once after a pause if it failed the way a recompiling
 * dev server fails. Only for steps whose effect is the same however often they
 * run (reading, searching, submitting invalid data, setting a field to one
 * value), so a retry cannot double a side effect - and a retried pass says so.
 * Create is not one: it can fail after submitting, and a retry would add a
 * second record.
 */
async function idempotentStep(ctx: Ctx, fn: () => Promise<Step>): Promise<Step> {
  const first = await step(ctx, fn);
  if (first.status !== "failed" || !TRANSIENT_DEV.test(`${first.message}\n${first.evidence ?? ""}`)) return first;
  await ctx.page.waitForTimeout(3_000);
  const second = await step(ctx, fn);
  return second.status === "passed"
    ? { ...second, message: `${second.message} (passed on a retry after a transient dev-server error: ${first.message})` }
    : second;
}

async function step(ctx: Ctx, fn: () => Promise<Step>): Promise<Step> {
  const before = ctx.pageErrors.length;
  try {
    const r = await fn();
    const thrown = ctx.pageErrors.slice(before);
    if (r.status === "passed" && thrown.length) {
      return { status: "failed", message: `The page threw while doing this: ${thrown[0]}`, evidence: thrown.join("\n") };
    }
    return r;
  } catch (e) {
    const thrown = ctx.pageErrors.slice(before);
    return {
      status: "failed",
      message: (e as Error)?.message?.split("\n")[0] ?? String(e),
      evidence: [(e as Error)?.message ?? "", ...thrown].filter(Boolean).join("\n"),
    };
  }
}

async function apiJson(request: APIRequestContext, target: VerifyTarget, path: string) {
  const res = await request.get(url(target, path), { timeout: STEP_TIMEOUT_MS });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Not JSON - reported through the status.
  }
  return { status: res.status(), body };
}

async function entityFlow(ctx: Ctx, entity: EntitySpec, isolation?: () => Promise<APIRequestContext>): Promise<CheckResult[]> {
  const { target, page, request, tag } = ctx;
  const paths = entityPaths(entity);
  const id = (s: string) => `acceptance:${entity.plural}:${s}`;
  const name = (s: string) => `${entity.pluralLabel}: ${s}`;
  const out: CheckResult[] = [];
  const marker = displayField(entity);
  const values = Object.fromEntries(entity.fields.map((f) => [f.name, sampleFieldValue(f, tag)]));
  const skip = (s: string, label: string, why: string) =>
    out.push({ id: id(s), category: "functional", name: name(label), status: "skipped", severity: "blocking", message: why, skippedReason: why, repairable: false, durationMs: 0 });

  let recordId: string | null = null;

  // Create, through the real form.
  let started = Date.now();
  if (entity.operations.includes("create")) {
    const r = await step(ctx, async () => {
      await page.goto(url(target, paths.create), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
      for (const field of entity.fields) await fillField(page, field, values[field.name]);
      await page.getByRole("button", { name: createButtonLabel(entity) }).click();
      await page.waitForURL(new RegExp(`/${entity.plural}/(?!new\\b)[^/?#]+$`), { timeout: STEP_TIMEOUT_MS });
      recordId = new URL(page.url()).pathname.split("/").pop() ?? null;
      return { status: "passed", message: `Created a ${entity.label.toLowerCase()} through the form (id ${recordId})` };
    });
    out.push(result(id("create"), name("create through the form"), r, started));
  } else {
    skip("create", "create", "The spec does not include create");
  }

  if (!recordId) {
    for (const [s, l] of [["persist", "persists after refresh"], ["update", "edit"], ["validation", "server-side validation"], ["delete", "delete"]] as const) {
      skip(s, l, "No record was created to test with");
    }
    return out;
  }

  // Persistence: a fresh load of the list, and the API, both have it.
  started = Date.now();
  out.push(
    result(
      id("persist"),
      name("persists after refresh"),
      await idempotentStep(ctx, async () => {
        const api = await apiJson(request, target, paths.apiItem(recordId!));
        if (api.status !== 200) {
          return { status: "failed", message: `GET ${paths.apiItem(recordId!)} returned ${api.status} for the record just created`, evidence: JSON.stringify(api.body).slice(0, 800) };
        }
        await page.goto(url(target, paths.list), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
        await page.reload({ waitUntil: "load" });
        if (marker) {
          await page.getByTestId(rowTestId(entity)).filter({ hasText: values[marker.name] }).first().waitFor({ timeout: STEP_TIMEOUT_MS });
        }
        return { status: "passed", message: "The record is in the API and on the list after a reload" };
      }),
      started,
    ),
  );

  // Search, when the spec asks for it.
  const searchable = entity.fields.find((f) => f.searchable);
  if (entity.operations.includes("search") && searchable) {
    started = Date.now();
    out.push(
      result(
        id("search"),
        name("search"),
        await idempotentStep(ctx, async () => {
          await page.goto(url(target, paths.list), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
          const box = page.getByLabel(searchLabel(entity), { exact: true });
          await box.fill(values[searchable.name]);
          await page.getByTestId(rowTestId(entity)).filter({ hasText: values[searchable.name] }).first().waitFor({ timeout: STEP_TIMEOUT_MS });
          await box.fill(`zz-no-match-${tag}`);
          await page.waitForFunction(
            (testId) => document.querySelectorAll(`[data-testid="${testId}"]`).length === 0,
            rowTestId(entity),
            { timeout: STEP_TIMEOUT_MS },
          );
          return { status: "passed", message: "Search finds the record and an unmatched query shows none" };
        }),
        started,
        "warning",
      ),
    );
  }

  // Update through the edit form; the new value must survive a reload.
  if (entity.operations.includes("update") && marker) {
    started = Date.now();
    out.push(
      result(
        id("update"),
        name("edit"),
        // Retried: it sets one field to one value, so twice is the same as once.
        // Seen failing at the fill, before saving, on a dev server still
        // recompiling after a restore.
        await idempotentStep(ctx, async () => {
          const next = marker.type === "email" ? `pixe.edited.${tag}@example.com` : `${values[marker.name]} edited`.slice(0, marker.max ?? 200);
          await page.goto(url(target, paths.detail(recordId!)), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
          await fillField(page, marker, next);
          const saved = page.waitForResponse((r) => r.url().includes(paths.apiItem(recordId!)) && r.request().method() !== "GET", { timeout: STEP_TIMEOUT_MS });
          await page.getByRole("button", { name: saveButtonLabel }).click();
          const res = await saved;
          if (res.status() >= 400) return { status: "failed", message: `Saving returned ${res.status()}`, evidence: (await res.text()).slice(0, 800) };
          await page.reload({ waitUntil: "load" });
          const value = await page.getByLabel(marker.label, { exact: true }).inputValue();
          return value === next
            ? { status: "passed", message: "The edit was saved and is there after a reload" }
            : { status: "failed", message: `After saving and reloading, ${marker.label} reads "${value}" instead of "${next}"` };
        }),
        started,
      ),
    );
  } else if (entity.operations.includes("update")) {
    skip("update", "edit", "No text field to edit");
  }

  // Another account must not be able to read this record.
  if (isolation) {
    started = Date.now();
    out.push(
      result(
        id("isolation"),
        name("other users cannot read it"),
        await idempotentStep(ctx, async () => {
          const other = await isolation();
          const item = await apiJson(other, target, paths.apiItem(recordId!));
          const list = await apiJson(other, target, paths.api);
          const listed = JSON.stringify(list.body ?? "").includes(recordId!);
          if (item.status === 200 || listed) {
            return { status: "failed", message: `A different signed-in user could read this record (GET returned ${item.status}${listed ? ", and it was in their list" : ""})` };
          }
          return { status: "passed", message: `A different user gets ${item.status} for it and does not see it listed` };
        }),
        started,
      ),
    );
  }

  // Server-side validation: the API itself must refuse bad input, whatever the form does.
  if (entity.operations.includes("create")) {
    started = Date.now();
    out.push(
      result(
        id("validation"),
        name("server-side validation"),
        await idempotentStep(ctx, async () => {
          const problems: string[] = [];
          const required = entity.fields.filter((f) => f.required);
          if (!required.length && !entity.fields.some((f) => invalidFieldValue(f) !== null)) {
            return { status: "skipped", message: "No required or typed fields to validate" };
          }
          if (required.length) {
            const res = await request.post(url(target, paths.api), { data: {}, timeout: STEP_TIMEOUT_MS });
            if (res.status() !== 400) problems.push(`POST with no fields returned ${res.status()} (expected 400)`);
          }
          for (const field of entity.fields) {
            const bad = invalidFieldValue(field);
            if (bad === null) continue;
            const res = await request.post(url(target, paths.api), { data: { ...values, [field.name]: bad }, timeout: STEP_TIMEOUT_MS });
            if (res.status() !== 400) problems.push(`POST with ${field.name}="${bad.slice(0, 30)}" returned ${res.status()} (expected 400)`);
            if (res.status() === 201) {
              // It got in; take it back out so the data the user sees stays clean.
              const body = (await res.json().catch(() => null)) as { item?: { id?: string } } | null;
              if (body?.item?.id) await request.delete(url(target, paths.apiItem(body.item.id))).catch(() => {});
            }
          }
          // And the form shows the refusal to the person filling it in.
          await page.goto(url(target, paths.create), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
          await page.getByRole("button", { name: createButtonLabel(entity) }).click();
          await page.waitForTimeout(600);
          const flagged = await page.locator("[aria-invalid='true'], [role='alert'], :invalid").count();
          if (required.length && !flagged) problems.push("Submitting the empty form showed no error to the user");
          if (new URL(page.url()).pathname !== paths.create) problems.push("Submitting the empty form navigated away as if it had succeeded");
          return problems.length
            ? { status: "failed", message: problems[0], evidence: problems.join("\n") }
            : { status: "passed", message: "The API rejects missing and malformed values with 400, and the form shows the error" };
        }),
        started,
      ),
    );
  }

  // Delete through the UI; it must be gone from the list and the API.
  if (entity.operations.includes("delete")) {
    started = Date.now();
    out.push(
      result(
        id("delete"),
        name("delete"),
        await step(ctx, async () => {
          await page.goto(url(target, paths.detail(recordId!)), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
          await page.getByRole("button", { name: deleteButtonLabel, exact: true }).click();
          const deleted = page.waitForResponse((r) => r.url().includes(paths.apiItem(recordId!)) && r.request().method() === "DELETE", { timeout: STEP_TIMEOUT_MS });
          await page.getByRole("button", { name: confirmDeleteButtonLabel }).click();
          const res = await deleted;
          if (res.status() >= 400) return { status: "failed", message: `DELETE returned ${res.status()}` };
          const api = await apiJson(request, target, paths.apiItem(recordId!));
          if (api.status !== 404) return { status: "failed", message: `After deleting, GET still returned ${api.status}` };
          await page.goto(url(target, paths.list), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
          if (marker && (await page.getByTestId(rowTestId(entity)).filter({ hasText: values[marker.name] }).count())) {
            return { status: "failed", message: "The deleted record is still on the list" };
          }
          return { status: "passed", message: "Deleted through the UI; gone from the list and the API" };
        }),
        started,
      ),
    );
  }

  return out;
}

async function register(context: BrowserContext, target: VerifyTarget, tag: string): Promise<{ ok: boolean; detail: string }> {
  // Test credentials for the app under test, generated here and never reused.
  const res = await context.request.post(url(target, "/api/auth/register"), {
    data: { email: `pixe.user.${tag}@example.com`, password: `Pixe-${tag}-Aa1!`, name: `Pixe ${tag}` },
    timeout: STEP_TIMEOUT_MS,
  });
  return { ok: res.status() === 201 || res.status() === 200, detail: `register returned ${res.status()}` };
}

export async function runAcceptanceChecks(target: VerifyTarget): Promise<CheckResult[]> {
  const spec = target.appSpec;
  if (!spec || spec.kind !== "fullstack") return [];

  const browser = await launchBrowser();
  if (!browser) {
    return [
      {
        id: "acceptance:all",
        category: "functional",
        name: "Acceptance tests",
        status: "error",
        severity: "blocking",
        message: "No headless browser could be launched to run the acceptance tests",
        repairable: false,
        durationMs: 0,
      },
    ];
  }

  const out: CheckResult[] = [];
  const tag = randomBytes(4).toString("hex");
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    // Every navigation, reload and wait gets the step's own budget, not Playwright's 30s default.
    page.setDefaultNavigationTimeout(STEP_TIMEOUT_MS);
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const ctx: Ctx = { target, page, request: context.request, pageErrors, tag };

    let isolation: (() => Promise<APIRequestContext>) | undefined;

    if (spec.auth.required) {
      // Signed out: private pages and the API must refuse.
      let started = Date.now();
      const anon = await browser.newContext();
      const first = spec.entities[0];
      out.push(
        result(
          "acceptance:auth:protected",
          "Sign-in required for private pages and API",
          await step(ctx, async () => {
            const problems: string[] = [];
            if (first) {
              const api = await anon.request.get(url(target, entityPaths(first).api), { maxRedirects: 0, timeout: STEP_TIMEOUT_MS });
              if (api.status() !== 401) problems.push(`Signed-out GET ${entityPaths(first).api} returned ${api.status()} (expected 401)`);
              const anonPage = await anon.newPage();
              await anonPage.goto(url(target, entityPaths(first).list), { waitUntil: "load", timeout: STEP_TIMEOUT_MS });
              if (!new URL(anonPage.url()).pathname.startsWith("/login")) problems.push(`Signed-out visit to ${entityPaths(first).list} was not sent to /login (ended at ${new URL(anonPage.url()).pathname})`);
            }
            return problems.length ? { status: "failed", message: problems[0], evidence: problems.join("\n") } : { status: "passed", message: "Signed-out visitors are refused (401) and redirected to sign in" };
          }),
          started,
        ),
      );
      await anon.close().catch(() => {});

      started = Date.now();
      const signedUp = await register(context, target, tag);
      out.push(
        result(
          "acceptance:auth:register",
          "A new account can register and is signed in",
          signedUp.ok
            ? { status: "passed", message: "Registered a test account and received a session" }
            : { status: "failed", message: `Could not register a test account: ${signedUp.detail}` },
          started,
        ),
      );
      if (!signedUp.ok) return out;

      if (spec.entities.some((e) => e.ownedByUser)) {
        isolation = async () => {
          const other = await browser.newContext();
          const r = await register(other, target, `${tag}b`);
          if (!r.ok) throw new Error(`Could not register a second test account: ${r.detail}`);
          return other.request;
        };
      }
    }

    for (const entity of spec.entities) {
      out.push(...(await entityFlow(ctx, entity, entity.ownedByUser ? isolation : undefined)));
    }
    await context.close().catch(() => {});
  } finally {
    await browser.close().catch(() => {});
  }
  return out;
}
