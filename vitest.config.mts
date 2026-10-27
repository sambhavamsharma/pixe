import { configDefaults, defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  // These are plain Node logic tests with no CSS involved, but Vite otherwise
  // auto-discovers the app's postcss.config.mjs (Tailwind v4's string-plugin
  // format, which only Next's own PostCSS loader knows how to resolve) and
  // fails trying to load it. Short-circuit that discovery entirely.
  css: { postcss: { plugins: [] } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Harnesses that drive real builds, real dev servers and real installs are
    // not unit tests: `npm test` must not start one. They run with
    // vitest.e2e.config.mts (end-to-end) or by name.
    exclude: [...configDefaults.exclude, "src/**/_*.test.ts", "src/**/*.e2e.test.ts"],
  },
});
