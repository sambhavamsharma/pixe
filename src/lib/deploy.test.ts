import { describe, expect, it } from "vitest";
import { shouldUpload } from "./deploy";

describe("shouldUpload", () => {
  it("uploads ordinary project files", () => {
    for (const p of ["app/page.tsx", "package.json", "public/hero.png", "lib/utils.ts"]) {
      expect(shouldUpload(p)).toBe(true);
    }
  });

  // A deploy makes files reachable at a public URL; this is the one exclusion
  // that cannot be undone by deleting the deployment afterwards.
  it("never uploads an env file, at any depth or suffix", () => {
    for (const p of [".env", ".env.local", ".env.production", "nested/.env", "a/b/.env.local"]) {
      expect(shouldUpload(p)).toBe(false);
    }
  });

  it("never uploads build or dependency directories", () => {
    for (const p of ["node_modules/react/index.js", ".next/cache/x", ".git/config"]) {
      expect(shouldUpload(p)).toBe(false);
    }
  });

  it("does not mistake a legitimate file for an excluded one", () => {
    for (const p of ["app/environment.ts", "docs/env-setup.md", "src/envs.ts"]) {
      expect(shouldUpload(p)).toBe(true);
    }
  });
});
