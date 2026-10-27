import { afterEach, describe, expect, it } from "vitest";

import { childEnv } from "./child-env";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("childEnv", () => {
  it("never hands Pixe's database, keys or tokens to a process it starts", () => {
    Object.assign(process.env, {
      DATABASE_URL: "file:D:/pixe/prisma/dev.db",
      OPENROUTER_API_KEY: "sk-or-xyz",
      GITHUB_TOKEN: "ghp_xyz",
      VERCEL_TOKEN: "v",
      CLERK_SECRET_KEY: "sk_test",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk",
      TWENTYFIRST_API_KEY: "x",
      MODEL_PROVIDER: "openrouter",
      SESSION_SECRET: "s",
      SOME_SERVICE_TOKEN: "t",
      NODE_ENV: "development",
      PATH: "/usr/bin",
      MY_TOOL_SETTING: "/cache",
    });
    const env = childEnv();
    for (const k of ["DATABASE_URL", "OPENROUTER_API_KEY", "GITHUB_TOKEN", "VERCEL_TOKEN", "CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "TWENTYFIRST_API_KEY", "MODEL_PROVIDER", "SESSION_SECRET", "SOME_SERVICE_TOKEN", "NODE_ENV"]) {
      expect(env[k], k).toBeUndefined();
    }
    expect(env.PATH).toBe("/usr/bin");
    expect(env.MY_TOOL_SETTING).toBe("/cache");
  });

  it("does not pass Pixe's own Turbopack mode on to a preview", () => {
    Object.assign(process.env, { TURBOPACK: "1", NEXT_PRIVATE_WORKER: "1" });
    const env = childEnv();
    expect(env.TURBOPACK).toBeUndefined();
    expect(env.NEXT_PRIVATE_WORKER).toBeUndefined();
  });

  it("adds what the caller passes, and removes what it unsets", () => {
    process.env.FOO = "1";
    expect(childEnv({ BAR: "2", FOO: undefined })).toMatchObject({ BAR: "2" });
    expect(childEnv({ FOO: undefined }).FOO).toBeUndefined();
  });
});
