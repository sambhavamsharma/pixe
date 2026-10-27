import { describe, expect, it } from "vitest";

import { deriveAppSpec, finalizeEditedSpec, staticSpec } from "./app-spec/derive";
import { isFreeModelRequest } from "./request-quota";

/*
 * "Here's what I'll build": the user edits the plan before the build, and
 * everything that follows from it is derived again, so an edit can never
 * leave behind a test for a field that is gone or sign-in env without
 * sign-in.
 */

describe("an edited plan", () => {
  const derived = deriveAppSpec("Build a customer management app where each user signs in and manages their own customers", "Desk")!;

  it("drops the tests for a field the user removed", () => {
    const customer = derived.entities[0];
    const kept = customer.fields.filter((f) => f.name !== "phone");
    const edited = finalizeEditedSpec({ ...derived, entities: [{ ...customer, fields: kept }] });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.spec.entities[0].fields.map((f) => f.name)).not.toContain("phone");
    expect(JSON.stringify(edited.spec.acceptance)).not.toContain("phone");
  });

  it("turning sign-in off removes record ownership and the session secret", () => {
    const edited = finalizeEditedSpec({ ...derived, auth: { required: false, strategy: "local-credentials" } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.spec.auth).toEqual({ required: false, strategy: "none" });
    expect(edited.spec.entities.every((e) => !e.ownedByUser)).toBe(true);
    expect(edited.spec.env.map((e) => e.name)).not.toContain("SESSION_SECRET");
    expect(edited.spec.acceptance.some((a) => a.kind === "auth")).toBe(false);
  });

  it("refuses an edit that is not a valid app", () => {
    const edited = finalizeEditedSpec({ ...derived, entities: [{ ...derived.entities[0], fields: [] }] });
    expect(edited.ok).toBe(false);
  });

  it("a plain website gets no data layer", () => {
    expect(staticSpec("Ember & Oak", "A landing page").kind).toBe("static");
  });
});

describe("counting free-model requests", () => {
  it("counts a request as free only when every model in it is free", () => {
    expect(isFreeModelRequest(JSON.stringify({ model: "qwen/qwen3:free" }))).toBe(true);
    expect(isFreeModelRequest(JSON.stringify({ models: ["a:free", "b:free"] }))).toBe(true);
    expect(isFreeModelRequest(JSON.stringify({ model: "a:free", models: ["a:free", "openai/gpt-5"] }))).toBe(false);
    expect(isFreeModelRequest("not json")).toBe(false);
  });
});
