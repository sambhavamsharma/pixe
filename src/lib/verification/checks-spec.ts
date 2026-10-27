import type { AppSpec } from "@/lib/app-spec/schema";
import { entityPaths } from "@/lib/fullstack/conventions";
import { routesFromFiles } from "@/lib/routes";

import type { CheckResult } from "./types";

/**
 * Is the code still the application the spec describes?
 *
 * Pure and file-based: every declared page must exist, every entity must have
 * its model, its API and its pages. This is what stops a follow-up that
 * "redesigned the customer page" from quietly deleting the customer API, and
 * what stops a build from counting a page as done because a file with the
 * right name exists - the acceptance checks then test what the files do.
 */
export function checkAppSpecConsistency(spec: AppSpec, files: Record<string, string>): CheckResult[] {
  const out: CheckResult[] = [];
  const paths = new Set(Object.keys(files).map((f) => f.replace(/\\/g, "/").replace(/^\/?home\/user\//, "")));
  const routes = new Set(routesFromFiles(files).map((r) => r.path));
  const schema = files["prisma/schema.prisma"] ?? "";

  const result = (id: string, name: string, missing: string[], okMessage: string): CheckResult => ({
    id,
    category: "spec",
    name,
    status: missing.length ? "failed" : "passed",
    severity: "blocking",
    message: missing.length ? `Missing: ${missing.join(", ")}` : okMessage,
    ...(missing.length ? { evidence: [{ kind: "text" as const, text: missing.join("\n") }] } : {}),
    repairable: true,
    durationMs: 0,
  });

  const staticPages = spec.pages.filter((p) => !p.path.includes("["));
  if (staticPages.length) {
    const missing = staticPages.filter((p) => !routes.has(p.path)).map((p) => `page ${p.path} (${p.title})`);
    out.push(result("spec:pages", "Declared pages exist", missing, `All ${staticPages.length} declared page(s) exist`));
  }

  if (spec.kind === "fullstack") {
    for (const entity of spec.entities) {
      const p = entityPaths(entity);
      const missing: string[] = [];
      if (!new RegExp(`^\\s*model\\s+${entity.name}\\s*\\{`, "m").test(schema)) {
        missing.push(`model ${entity.name} in prisma/schema.prisma`);
      }
      const need: [string, boolean][] = [
        [p.files.apiCollection, entity.operations.some((o) => o === "list" || o === "create" || o === "search")],
        [p.files.apiItem, entity.operations.some((o) => o === "read" || o === "update" || o === "delete")],
        [p.files.listPage, entity.operations.includes("list")],
        [p.files.newPage, entity.operations.includes("create")],
        [p.files.detailPage, entity.operations.some((o) => o === "read" || o === "update")],
      ];
      for (const [file, needed] of need) if (needed && !paths.has(file)) missing.push(file);
      out.push(
        result(
          `spec:entity:${entity.plural}`,
          `${entity.label} data layer, API and pages`,
          missing,
          `${entity.label}: model, API and pages present`,
        ),
      );
    }
    if (spec.auth.required) {
      const missing = ["middleware.ts", "lib/auth/session.ts", "app/api/auth/login/route.ts"].filter((f) => !paths.has(f));
      out.push(result("spec:auth", "Sign-in is wired up", missing, "Session, middleware and login present"));
    }
  }
  return out;
}
