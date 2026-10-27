import { execSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deriveAppSpec } from "@/lib/app-spec/derive";
import { mergeAppSpec, parseSpecFromText, syncSpecWithCode } from "@/lib/app-spec/parse";
import { validateAppSpec, type AppSpec } from "@/lib/app-spec/schema";
import { checkAppSpecConsistency } from "@/lib/verification/checks-spec";

import { generateFullstackApp, prismaSchema } from "./codegen";
import { INTEGRATION_HTTP_SOURCE } from "./codegen-integrations";

/*
 * The generator's output has to compile and run, not just look right, so the
 * heaviest test here generates a real app into a copy of the sandbox template
 * and runs the Prisma generator and the TypeScript compiler over it.
 */

const TEMPLATE = path.resolve(__dirname, "../../../.local-sandbox/template");
const hasTemplate = fsSync.existsSync(path.join(TEMPLATE, "node_modules", "prisma"));

const customerSpec = (auth: boolean): AppSpec => {
  const spec = deriveAppSpec(
    auth
      ? "Build a customer management app where each user signs in and manages their own customers"
      : "Build an app to manage our customers - add, edit, search and delete them",
    "Customer Desk",
  );
  if (!spec) throw new Error("expected a spec");
  return spec;
};

describe("deriving a spec from a request", () => {
  it("recognises an application with data", () => {
    const spec = customerSpec(false);
    expect(spec.kind).toBe("fullstack");
    expect(spec.entities.map((e) => e.name)).toEqual(["Customer"]);
    expect(spec.auth.required).toBe(false);
    expect(spec.env.map((v) => v.name)).toEqual(["DATABASE_URL"]);
    expect(spec.acceptance.map((a) => a.id)).toContain("customers-persist");
  });

  it("adds sign-in and per-user ownership when the request asks for accounts", () => {
    const spec = customerSpec(true);
    expect(spec.auth).toEqual({ required: true, strategy: "local-credentials" });
    expect(spec.entities[0].ownedByUser).toBe(true);
    expect(spec.env.find((v) => v.name === "SESSION_SECRET")).toMatchObject({ secret: true, example: "" });
    expect(spec.acceptance.map((a) => a.id)).toContain("customers-isolation");
  });

  it("leaves a site of pages alone", () => {
    expect(deriveAppSpec("Build a landing site for a small specialty coffee roaster")).toBeNull();
    expect(deriveAppSpec("A portfolio for a photographer with a gallery and contact page")).toBeNull();
  });

  it("makes a generic record from 'manage my <things>'", () => {
    const spec = deriveAppSpec("I want a simple app to manage my recipes");
    expect(spec?.entities[0]).toMatchObject({ name: "Recipe", plural: "recipes" });
  });
});

describe("specs from the planner", () => {
  it("validates and completes a model's spec, filling what it left out", () => {
    const { spec, errors } = parseSpecFromText(
      `Plan...\n<app_spec>{"name":"Library","kind":"fullstack","entities":[{"name":"Book","fields":[{"name":"title","type":"string","required":true},{"name":"isbn","type":"string","unique":true}]}]}</app_spec>`,
    );
    expect(errors).toEqual([]);
    expect(spec?.entities[0]).toMatchObject({ plural: "books", label: "Book", pluralLabel: "Books" });
    expect(spec?.entities[0].fields[0].label).toBe("Title");
    expect(spec?.env.map((v) => v.name)).toContain("DATABASE_URL");
  });

  it("refuses a spec that would collide with the generated data layer", () => {
    const { spec, errors } = parseSpecFromText(
      `<app_spec>{"name":"x","kind":"fullstack","entities":[{"name":"User","fields":[{"name":"id","type":"string"}]}]}</app_spec>`,
    );
    expect(spec).toBeNull();
    expect(errors.join(" ")).toMatch(/reserved/);
  });

  it("merges a follow-up's spec without dropping what it did not mention", () => {
    const base = customerSpec(false);
    const { spec: update } = parseSpecFromText(
      `<app_spec>{"name":"x","kind":"fullstack","entities":[{"name":"Customer","fields":[{"name":"vip","type":"boolean"}]},{"name":"Order","fields":[{"name":"total","type":"float","required":true}]}]}</app_spec>`,
    );
    const merged = mergeAppSpec(base, update!);
    expect(merged.entities.map((e) => e.name)).toEqual(["Customer", "Order"]);
    expect(merged.entities[0].fields.map((f) => f.name)).toEqual(["name", "email", "phone", "company", "status", "notes", "vip"]);
    expect(validateAppSpec(merged).ok).toBe(true);
  });

  it("learns a column the coding agent added to the schema", () => {
    const spec = customerSpec(false);
    const schema = prismaSchema(spec).replace("  notes String?", "  notes String?\n  loyaltyPoints Int?");
    const synced = syncSpecWithCode(spec, { "prisma/schema.prisma": schema });
    expect(synced.entities[0].fields.at(-1)).toMatchObject({ name: "loyaltyPoints", type: "int", required: false });
  });
});

describe("consistency between the spec and the code", () => {
  it("passes for generated code and names what a follow-up deleted", () => {
    const spec = customerSpec(true);
    const { files } = generateFullstackApp(spec, { packageJson: "{}" });
    expect(checkAppSpecConsistency(spec, files).every((c) => c.status === "passed")).toBe(true);

    delete files["app/api/customers/[id]/route.ts"];
    const failed = checkAppSpecConsistency(spec, files).filter((c) => c.status === "failed");
    expect(failed.map((c) => c.id)).toEqual(["spec:entity:customers"]);
    expect(failed[0].message).toContain("app/api/customers/[id]/route.ts");
  });
});

describe("generated code", () => {
  it("never puts a secret or Pixe's own configuration into the project", () => {
    const spec = customerSpec(true);
    const { files, previewEnv } = generateFullstackApp(spec, { packageJson: "{}" });
    const all = Object.values(files).join("\n");
    expect(all).not.toContain(previewEnv.SESSION_SECRET);
    expect(all).not.toMatch(/clerk/i);
    expect(files[".env.example"]).toMatch(/^SESSION_SECRET=$/m);
    expect(Object.keys(files)).not.toContain(".env");
  });

  it.skipIf(!hasTemplate)(
    "compiles against the real template, with and without sign-in and integrations",
    async () => {
      for (const variant of ["plain", "auth"] as const) {
        const dir = path.join(path.dirname(TEMPLATE), `codegen-test-${variant}`);
        await fs.rm(dir, { recursive: true, force: true });
        await fs.cp(TEMPLATE, dir, {
          recursive: true,
          filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}.next`),
        });
        await fs.symlink(path.join(TEMPLATE, "node_modules"), path.join(dir, "node_modules"), "junction");
        try {
          const spec: AppSpec = {
            ...customerSpec(variant === "auth"),
            integrations:
              variant === "auth"
                ? [
                    {
                      name: "weather",
                      label: "Weather",
                      baseUrlEnv: "WEATHER_BASE_URL",
                      apiKeyEnv: "WEATHER_API_KEY",
                      authHeader: "Authorization",
                      authScheme: "Bearer",
                      operations: [{ name: "forecast", method: "GET", path: "/v1/forecast/{city}", description: "" }],
                    },
                  ]
                : [],
          };
          const pkg = await fs.readFile(path.join(dir, "package.json"), "utf8");
          const app = generateFullstackApp(spec, { packageJson: pkg });
          for (const [rel, content] of Object.entries(app.files)) {
            await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
            await fs.writeFile(path.join(dir, rel), content, "utf8");
          }
          const env = { ...process.env, DATABASE_URL: "file:./dev.db" };
          execSync("npx prisma generate", { cwd: dir, env, stdio: "pipe" });
          let out = "";
          try {
            execSync("npx tsc --noEmit --pretty false", { cwd: dir, env, stdio: "pipe" });
          } catch (e) {
            out = String((e as { stdout?: Buffer }).stdout ?? e);
          }
          expect(out, `${variant}: ${out}`).toBe("");
        } finally {
          await fs.unlink(path.join(dir, "node_modules")).catch(() => {});
          await fs.rm(dir, { recursive: true, force: true });
        }
      }
    },
    600_000,
  );
});

describe("the generated integration request module", () => {
  // Written by the test itself, so it is imported by path and typed by hand.
  interface HttpModule {
    integrationRequest: (r: { url: string; method?: "GET" | "POST"; headers?: Record<string, string> }) => Promise<unknown>;
    assertAllowedUrl: (raw: string) => Promise<URL>;
    redact: (text: string, secrets: string[]) => string;
    integrationErrorStatus: (e: unknown) => { status: number; message: string };
    IntegrationError: new (message: string, kind: string) => Error;
  }
  let mod: HttpModule;
  let server: http.Server;
  let base = "";
  let hits = 0;
  const file = path.join(__dirname, "__generated_http.ts");

  beforeAll(async () => {
    await fs.writeFile(file, INTEGRATION_HTTP_SOURCE, "utf8");
    const target = "./__generated_http";
    mod = (await import(/* @vite-ignore */ target)) as HttpModule;
    server = http.createServer((req, res) => {
      hits += 1;
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname === "/ok") return res.end(JSON.stringify({ ok: true, auth: req.headers.authorization ?? null }));
      if (url.pathname === "/flaky" && hits % 2 === 1) return void res.writeHead(503).end("{}");
      if (url.pathname === "/flaky") return res.end(JSON.stringify({ ok: true }));
      if (url.pathname === "/slow") return void setTimeout(() => res.end("{}"), 5_000);
      if (url.pathname === "/big") return res.end(JSON.stringify({ x: "y".repeat(2_000_000) }));
      if (url.pathname === "/redirect-private") return void res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" }).end();
      if (url.pathname === "/text") return res.end("not json");
      res.writeHead(404).end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    server?.close();
    await fs.rm(file, { force: true });
    delete process.env.INTEGRATIONS_ALLOW_LOCAL;
  });

  it("refuses plain http and private addresses unless local development is explicitly allowed", async () => {
    delete process.env.INTEGRATIONS_ALLOW_LOCAL;
    await expect(mod.integrationRequest({ url: `${base}/ok` })).rejects.toMatchObject({ kind: "blocked" });
    await expect(mod.assertAllowedUrl("https://127.0.0.1/x")).rejects.toMatchObject({ kind: "blocked" });
    await expect(mod.assertAllowedUrl("https://user:pw@example.com/")).rejects.toMatchObject({ kind: "blocked" });
    await expect(mod.assertAllowedUrl("ftp://example.com/")).rejects.toMatchObject({ kind: "blocked" });
  });

  it("makes a request, retries a 503 once, and returns parsed JSON", async () => {
    process.env.INTEGRATIONS_ALLOW_LOCAL = "true";
    await expect(mod.integrationRequest({ url: `${base}/ok`, headers: { Authorization: "Bearer k" } })).resolves.toEqual({ ok: true, auth: "Bearer k" });
    await expect(mod.integrationRequest({ url: `${base}/flaky` })).resolves.toEqual({ ok: true });
  });

  it("does not retry a POST", async () => {
    process.env.INTEGRATIONS_ALLOW_LOCAL = "true";
    const before = hits;
    await expect(mod.integrationRequest({ url: `${base}/missing`, method: "POST" })).rejects.toMatchObject({ kind: "upstream", upstreamStatus: 404 });
    expect(hits - before).toBe(1);
  });

  it("re-checks every redirect, so an allowed URL cannot bounce to the metadata service", async () => {
    // Loopback is allowed for the mock server; the link-local hop it redirects to is not.
    process.env.INTEGRATIONS_ALLOW_LOCAL = "true";
    await expect(mod.integrationRequest({ url: `${base}/redirect-private` })).rejects.toMatchObject({ kind: "blocked" });
    await expect(mod.assertAllowedUrl("http://10.0.0.5/")).rejects.toMatchObject({ kind: "blocked" });
  });

  it("caps the response size and rejects non-JSON", async () => {
    process.env.INTEGRATIONS_ALLOW_LOCAL = "true";
    await expect(mod.integrationRequest({ url: `${base}/big` })).rejects.toMatchObject({ kind: "invalid-response" });
    await expect(mod.integrationRequest({ url: `${base}/text` })).rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("scrubs secrets out of error messages", () => {
    expect(mod.redact("failed calling https://api.example.com/?key=sk-123456789", ["sk-123456789"])).toBe(
      "failed calling https://api.example.com/?key=[redacted]",
    );
  });

  it("maps failures to HTTP statuses without leaking internals", () => {
    expect(mod.integrationErrorStatus(new mod.IntegrationError("X_BASE_URL is not set", "config"))).toEqual({ status: 503, message: "X_BASE_URL is not set" });
    expect(mod.integrationErrorStatus(new Error("boom")).status).toBe(500);
  });
});
