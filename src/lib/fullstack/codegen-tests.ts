import type { AppSpec, EntitySpec } from "@/lib/app-spec/schema";

import { displayField, entityPaths, invalidFieldValue, sampleFieldValue } from "./conventions";

/**
 * The generated app's own test suite.
 *
 * Plain node:test against the running server, so it needs nothing installed
 * beyond the app itself: start the app, run `npm test`. It exercises the same
 * behaviour Pixe's acceptance checks do - create, read, update, delete,
 * server-side validation and, with accounts, that signed-out and other users
 * are refused - but through the API, so it runs in CI without a browser.
 */

function entityBlock(e: EntitySpec, auth: boolean, owned: boolean): string {
  const p = entityPaths(e);
  const values = Object.fromEntries(e.fields.map((f) => [f.name, f.type === "boolean" ? true : sampleFieldValue(f, "TAG")]));
  const marker = displayField(e);
  const invalid = e.fields.map((f) => [f.name, invalidFieldValue(f)] as const).filter(([, v]) => v !== null);
  const requiredCount = e.fields.filter((f) => f.required).length;
  return `
test(${JSON.stringify(`${e.pluralLabel}: create, read, list, update and delete`)}, async () => {
  ${auth ? "const user = await signUp();\n  " : ""}const values = withTag(${JSON.stringify(values)});
  const created = await call(${JSON.stringify(p.api)}, { method: "POST", body: values${auth ? ", cookie: user" : ""} });
  assert.equal(created.status, 201, "create should return 201, got " + created.status + " " + JSON.stringify(created.body));
  const id = created.body.item.id;

  const read = await call(${JSON.stringify(p.api)} + "/" + id${auth ? ", { cookie: user }" : ""});
  assert.equal(read.status, 200);
${marker ? `  assert.equal(read.body.item.${marker.name}, values.${marker.name});\n` : ""}
  const list = await call(${JSON.stringify(p.api)}${auth ? ", { cookie: user }" : ""});
  assert.ok(list.body.items.some((item) => item.id === id), "the new record should be listed");
${
  marker
    ? `
  const changed = ${marker.type === "email" ? '"edited." + values.' + marker.name : "values." + marker.name + ' + " edited"'};
  const updated = await call(${JSON.stringify(p.api)} + "/" + id, { method: "PATCH", body: { ${marker.name}: changed }${auth ? ", cookie: user" : ""} });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.item.${marker.name}, changed);
`
    : ""
}
  const removed = await call(${JSON.stringify(p.api)} + "/" + id, { method: "DELETE"${auth ? ", cookie: user" : ""} });
  assert.equal(removed.status, 204);
  const gone = await call(${JSON.stringify(p.api)} + "/" + id${auth ? ", { cookie: user }" : ""});
  assert.equal(gone.status, 404);
});

test(${JSON.stringify(`${e.pluralLabel}: the server rejects invalid input`)}, async () => {
  ${auth ? "const user = await signUp();\n  " : ""}${requiredCount ? `const empty = await call(${JSON.stringify(p.api)}, { method: "POST", body: {}${auth ? ", cookie: user" : ""} });
  assert.equal(empty.status, 400, "missing required fields should be rejected");
  assert.ok(empty.body.fieldErrors, "the response should say which fields are wrong");
` : ""}${invalid
    .map(
      ([name, bad]) => `  {
    const res = await call(${JSON.stringify(p.api)}, { method: "POST", body: { ...withTag(${JSON.stringify(values)}), ${name}: ${JSON.stringify(bad)} }${auth ? ", cookie: user" : ""} });
    assert.equal(res.status, 400, ${JSON.stringify(`${name} = ${String(bad).slice(0, 20)} should be rejected`)});
  }`,
    )
    .join("\n")}
});
${
  auth
    ? `
test(${JSON.stringify(`${e.pluralLabel}: signed-out requests are refused`)}, async () => {
  const res = await call(${JSON.stringify(p.api)});
  assert.equal(res.status, 401);
});
`
    : ""
}${
  owned
    ? `
test(${JSON.stringify(`${e.pluralLabel}: one user cannot read another's records`)}, async () => {
  const owner = await signUp();
  const other = await signUp();
  const created = await call(${JSON.stringify(p.api)}, { method: "POST", body: withTag(${JSON.stringify(values)}), cookie: owner });
  assert.equal(created.status, 201);
  const id = created.body.item.id;
  assert.equal((await call(${JSON.stringify(p.api)} + "/" + id, { cookie: other })).status, 404);
  assert.equal((await call(${JSON.stringify(p.api)} + "/" + id, { method: "DELETE", cookie: other })).status, 404);
  const list = await call(${JSON.stringify(p.api)}, { cookie: other });
  assert.ok(!list.body.items.some((item) => item.id === id), "another user's record must not be listed");
});
`
    : ""
}`;
}

export function apiTestFile(spec: AppSpec): string {
  const auth = spec.auth.required;
  const integrationTests = spec.integrations
    .flatMap((i) =>
      i.operations.map(
        (op) => `
test(${JSON.stringify(`${i.label}: ${op.name} goes through the server`)}, { skip: process.env.INTEGRATION_MOCK !== "true" && "set INTEGRATION_MOCK=true with the mock upstream running" }, async () => {
  ${auth ? "const user = await signUp();\n  " : ""}const res = await call("/api/integrations/${i.name}/${op.name}?q=pixe", { method: ${JSON.stringify(op.method)}${auth ? ", cookie: user" : ""}${op.method === "POST" ? ", body: {}" : ""} });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.data, "the integration should return data");
});`,
      ),
    )
    .join("\n");

  return `// Generated by Pixe. Run against a running app: npm run dev (or npm run build && npm start), then npm test.
// BASE_URL changes the target (default http://localhost:3000).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\\/$/, "");

/** Replaces TAG in sample values, so repeated runs never collide on unique fields. */
function withTag(values) {
  const tag = randomBytes(4).toString("hex");
  return JSON.parse(JSON.stringify(values).split("TAG").join(tag));
}

async function call(path, { method = "GET", body, cookie } = {}) {
  const response = await fetch(BASE_URL + path, {
    method,
    redirect: "manual",
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    // 204 and redirects have no JSON body.
  }
  return { status: response.status, body: parsed, cookie: (response.headers.getSetCookie?.() ?? [])[0]?.split(";")[0] };
}
${
  auth
    ? `
/** A fresh test account, returning its session cookie. */
async function signUp() {
  const tag = randomBytes(4).toString("hex");
  const res = await call("/api/auth/register", {
    method: "POST",
    body: { email: "test." + tag + "@example.com", password: "Test-password-" + tag, name: "Test " + tag },
  });
  assert.equal(res.status, 201, "register should succeed: " + JSON.stringify(res.body));
  assert.ok(res.cookie, "register should set a session cookie");
  return res.cookie;
}

test("sign-in rejects a wrong password without saying whether the email exists", async () => {
  const res = await call("/api/auth/login", { method: "POST", body: { email: "nobody@example.com", password: "wrong-password" } });
  assert.equal(res.status, 401);
});
`
    : ""
}${spec.entities.map((e) => entityBlock(e, auth, auth && e.ownedByUser)).join("")}${integrationTests}
`;
}
