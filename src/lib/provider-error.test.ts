import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgent, openai } from "@inngest/agent-kit";

import { ProviderError, kindFor, statusOf } from "./provider-error";

afterEach(() => vi.unstubAllGlobals());

describe("statusOf", () => {
  it("reads the status from the field, whatever the message says", () => {
    // The point of the class: rewording a message can no longer stop failover.
    expect(statusOf(new ProviderError(429, "Slow down please"))).toBe("429");
    expect(statusOf(new ProviderError(401, "nope"))).toBe("401");
  });

  it("trusts the field over a contradicting message", () => {
    expect(statusOf(new ProviderError(402, "something (status code: 500)"))).toBe("402");
  });

  it("finds a ProviderError wrapped as a cause", () => {
    const wrapped = new Error("agent failed", { cause: new Error("inner", { cause: new ProviderError(403, "x") }) });
    expect(statusOf(wrapped)).toBe("403");
  });

  it("falls back to the text for errors raised elsewhere", () => {
    expect(statusOf(new Error("Request failed with status code: 402"))).toBe("402");
  });

  it("returns undefined when there is no status anywhere", () => {
    expect(statusOf(new Error("socket hang up"))).toBeUndefined();
    expect(statusOf(undefined)).toBeUndefined();
  });

  it("survives a cause cycle", () => {
    const a = new Error("a") as Error & { cause?: unknown };
    const b = new Error("b", { cause: a });
    a.cause = b;
    expect(statusOf(a)).toBeUndefined();
  });
});

describe("kindFor", () => {
  it("classifies the statuses failover cares about", () => {
    expect(kindFor(401)).toBe("auth");
    expect(kindFor(403)).toBe("auth");
    expect(kindFor(402)).toBe("credit");
    expect(kindFor(429)).toBe("rate-limit");
    expect(kindFor(500)).toBe("other");
  });
});

/*
 * The typed path only works if agent-kit lets the thrown error through
 * unchanged. If it ever wraps it in a new Error without a cause, statusOf
 * silently falls back to the message text - this test would then fail and
 * say so, instead of failover quietly depending on wording again.
 */
describe("through agent-kit", () => {
  it("receives the very ProviderError the fetch layer threw", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // Deliberately no "status code" in the text.
        throw new ProviderError(429, "allowance spent", "quota");
      }),
    );
    const agent = createAgent({
      name: "probe",
      system: "x",
      model: openai({ model: "fake", apiKey: "k", baseUrl: "https://fake-llm.test/v1/" }),
    });

    const caught = await agent.run("hello").then(
      () => null,
      (e: unknown) => e,
    );

    expect(caught).toBeInstanceOf(ProviderError);
    expect(statusOf(caught)).toBe("429");
    expect((caught as ProviderError).kind).toBe("quota");
  });
});
