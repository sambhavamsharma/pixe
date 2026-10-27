import path from "node:path";

import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

/*
 * End-to-end harness: real sandboxes, real dev servers, real browsers, a real
 * npm install of the export. Slow (tens of minutes) and needs the network for
 * npm and Next's web fonts. Run with:
 *
 *   npx vitest run --config vitest.e2e.config.mts
 *
 * It uses its own SQLite database under .local-sandbox/e2e, never prisma/dev.db.
 * Tests that call a model (E2E_AGENT=1) use whatever provider Settings has for
 * the e2e user - by default none, so those are skipped unless asked for.
 */
const E2E_DIR = path.join(process.cwd(), ".local-sandbox", "e2e");

export default defineConfig(() => ({
  plugins: [tsconfigPaths()],
  css: { postcss: { plugins: [] } },
  test: {
    environment: "node",
    include: ["src/**/*.e2e.test.ts"],
    // Set before any test file is imported - the sandbox module reads
    // SANDBOX_PROVIDER at load time, so a dotenv call inside a test is too late.
    env: {
      ...loadEnv("", process.cwd(), ""),
      SANDBOX_PROVIDER: "local",
      DATABASE_URL: `file:${path.join(E2E_DIR, "e2e.db").split(path.sep).join("/")}`,
      PIXE_CHECKPOINT_DIR: path.join(E2E_DIR, "checkpoints"),
    },
    globalSetup: ["src/e2e/global-setup.ts"],
    testTimeout: 3_600_000,
    hookTimeout: 1_800_000,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
  },
}));
