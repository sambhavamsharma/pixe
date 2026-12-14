import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const nextConfig = (phase: string): NextConfig => ({
  distDir: phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next",
  // Axe serializes functions into the browser, so leave its Node package unbundled.
  serverExternalPackages: ["@axe-core/playwright"],
  eslint: {
    ignoreDuringBuilds: true,
  },
});

export default nextConfig;
