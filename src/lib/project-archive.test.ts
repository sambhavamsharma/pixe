import { describe, expect, it } from "vitest";
import { missingDependencies, referencedPublicFiles } from "./project-archive";

describe("missingDependencies", () => {
  const pkg = {
    dependencies: { next: "15.3.3", react: "^19.0.0", "lucide-react": "^0.5.0" },
    devDependencies: { typescript: "^5" },
  };

  it("finds what the agent installed but no file lists", () => {
    const files = {
      "app/page.tsx": `import { motion } from "framer-motion";\nimport Link from "next/link";`,
      "app/chart.tsx": `import { LineChart } from "@nivo/line";\nimport { Sun } from "lucide-react";`,
    };
    expect(missingDependencies(files, pkg)).toEqual(["@nivo/line", "framer-motion"]);
  });

  it("ignores relative paths, the @ alias, node built-ins and non-code files", () => {
    const files = {
      "app/page.tsx": `import x from "./x";\nimport { cn } from "@/lib/utils";\nimport fs from "node:fs";\nimport path from "path";`,
      "app/spec.css": `@import "tailwindcss";`,
    };
    expect(missingDependencies(files, pkg)).toEqual([]);
  });
});

describe("referencedPublicFiles", () => {
  it("collects the photos and uploads the code points at", () => {
    const files = {
      "app/hero.tsx": `<img src="/assets/1a2b3c4d/hero.webp" /><img src='/uploads/logo.png' />`,
      "app/page.tsx": "background: url(/assets/1a2b3c4d/about.webp)",
    };
    expect(referencedPublicFiles(files).sort()).toEqual([
      "assets/1a2b3c4d/about.webp",
      "assets/1a2b3c4d/hero.webp",
      "uploads/logo.png",
    ]);
  });

  it("never follows a path out of public/", () => {
    expect(referencedPublicFiles({ "a.tsx": `"/assets/../../.env.png"` })).toEqual([]);
  });
});

describe("collectProjectFiles exclusions and setup docs", () => {
  it("ships .env.example but never a real .env, a database or the generated client", async () => {
    const { collectProjectFiles } = await import("./project-archive");
    const out = await collectProjectFiles({
      name: "Customer Desk",
      files: {
        "app/page.tsx": "export default function P() { return null }",
        "prisma/schema.prisma": "model X { id String @id }",
        "prisma/dev.db": "SQLite format 3",
        "prisma/dev.db-journal": "x",
        ".env": "SESSION_SECRET=real-secret",
        ".env.local": "X=1",
        ".env.example": "# Signs session cookies\nSESSION_SECRET=\n# SQLite file\nDATABASE_URL=file:./dev.db\n",
        "lib/generated/prisma/client.ts": "generated",
        "tests/api.test.mjs": "// tests",
        "package.json": "{\"name\":\"x\",\"dependencies\":{\"next\":\"15.3.3\"}}",
      },
      templateDir: null,
      workspaceDir: null,
      ownsWorkspace: false,
      credits: [],
      verification: { outcome: "verified_with_warnings", completedAt: "2026-10-22", stale: false, passed: 20, failed: 1, skipped: 2, errored: 0, blocking: [], warnings: ["a11y:/"] },
    });
    const paths = [...out.keys()].sort();
    expect(paths).toEqual([".env.example", "README.md", "VERIFICATION.md", "app/page.tsx", "package.json", "prisma/schema.prisma", "tests/api.test.mjs"]);
    const readme = String(out.get("README.md"));
    expect(readme).toContain("npx prisma db push");
    expect(readme).toContain("cp .env.example .env");
    expect(readme).toContain("| `SESSION_SECRET` | Signs session cookies |");
    expect(readme).toContain("npm test");
    expect(String(out.get("VERIFICATION.md"))).toContain("Verified with warnings");
    expect([...out.values()].join("\n")).not.toContain("real-secret");
  });
});
