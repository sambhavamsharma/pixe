import { localImportSpecifiers } from "@/lib/file-content";
import { missingDependencies } from "@/lib/project-archive";
import { missingFromSpec } from "@/lib/spec-detect";

import { didNotRun, readOrNull, runCommand, skipped, timed, type VerifyTarget } from "./context";
import type { CheckResult } from "./types";

/**
 * Checks that read the project rather than run it: the compiler, imports,
 * dependencies, configuration, environment, and the starter-page and
 * stylesheet invariants a site can violate while still compiling and serving.
 */

const CODE_FILE = /\.(tsx?|jsx?)$/;

/** Type-check output is capped: the first errors are the useful ones. */
const TSC_MAX_CHARS = 20_000;

export async function checkPage(target: VerifyTarget): Promise<CheckResult[]> {
  const page = await readOrNull(target.sandbox, "/home/user/app/page.tsx");

  const exists = await timed(
    { id: "page-exists", category: "static", name: "Home page exists", severity: "blocking" },
    async () =>
      page === null
        ? { status: "failed", message: "app/page.tsx could not be read. Write it with createOrUpdateFiles." }
        : { status: "passed", message: "app/page.tsx exists" },
  );

  // The untouched create-next-app template compiles and returns 200, so
  // tsc+HTTP alone would pass a build that produced nothing.
  const starter = await timed(
    { id: "starter-page", category: "static", name: "Home page replaced", severity: "blocking", file: "app/page.tsx" },
    async () =>
      page === null
        ? { status: "skipped", message: "No home page to inspect", skippedReason: "app/page.tsx is missing" }
        : page.includes("Get started by editing")
          ? {
              status: "failed",
              message: "app/page.tsx is still the default Next.js starter page. Replace it with the requested UI.",
            }
          : { status: "passed", message: "The starter page has been replaced" },
  );

  return [exists, starter];
}

/**
 * A layout without the stylesheet import compiles and serves 200 while
 * rendering completely unstyled, so nothing else here would notice.
 */
export async function checkStylesheet(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "stylesheet-import", category: "static", name: "Stylesheet loaded by the root layout", severity: "blocking", file: "app/layout.tsx" },
    async () => {
      const layout = await readOrNull(target.sandbox, "/home/user/app/layout.tsx");
      if (layout === null) {
        return { status: "failed", message: "app/layout.tsx is missing - every page needs a root layout." };
      }
      return /import\s+["']\.\/globals\.css["']/.test(layout)
        ? { status: "passed", message: 'app/layout.tsx imports "./globals.css"' }
        : {
            status: "failed",
            message:
              'app/layout.tsx does not import ./globals.css, so Tailwind is not loaded and the site renders unstyled. Add `import "./globals.css";` at the top.',
          };
    },
  );
}

export async function checkTypescript(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "typescript", category: "static", name: "TypeScript compiles", severity: "blocking" },
    async () => {
      const r = await runCommand(
        target.sandbox,
        `cd /home/user && timeout 300 npx tsc --noEmit --pretty false 2>&1 | head -c ${TSC_MAX_CHARS}; true`,
      );
      if (didNotRun(r)) throw new Error(r.spawnError ?? `the type checker could not be started (exit ${r.exitCode})`);
      const out = (r.stdout || r.stderr || "").trim();

      if (!out) return { status: "passed", message: "TypeScript is clean" };
      if (/error TS\d+/.test(out)) {
        const count = (out.match(/error TS\d+/g) ?? []).length;
        return {
          status: "failed",
          message: `TypeScript reports ${count} error${count === 1 ? "" : "s"}`,
          evidence: [{ kind: "command-output", text: out }],
        };
      }
      // Output that is not compiler diagnostics - "npx: command not found", a
      // crash - means the check did not run, not that the code is wrong.
      throw new Error(`tsc produced no diagnostics but did not succeed: ${out.slice(0, 300)}`);
    },
  );
}

/**
 * Local imports that point at files that do not exist.
 *
 * tsc reports these too, but as one line among many; this names each missing
 * file and where to create it, which is what a repair needs.
 */
export async function checkLocalImports(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "local-imports", category: "static", name: "Local imports resolve", severity: "blocking" },
    async () => {
      const missing: string[] = [];
      const exists = new Map<string, boolean>();
      const probe = async (p: string) => {
        if (!exists.has(p)) exists.set(p, (await readOrNull(target.sandbox, p)) !== null);
        return exists.get(p)!;
      };

      for (const [file, content] of Object.entries(target.files)) {
        if (!CODE_FILE.test(file)) continue;
        // A file recorded once but since deleted from disk imports nothing.
        if (!(await probe(file))) continue;
        for (const { specifier, candidates } of localImportSpecifiers(file, content)) {
          let found = false;
          for (const c of candidates) {
            if (await probe(c)) {
              found = true;
              break;
            }
          }
          if (!found) {
            missing.push(`${file} imports "${specifier}" (expected at ${candidates[1] ?? candidates[0]})`);
          }
        }
      }

      return missing.length
        ? {
            status: "failed",
            message: `${missing.length} import${missing.length === 1 ? "" : "s"} point at files that do not exist`,
            evidence: [{ kind: "text", text: missing.join("\n") }],
          }
        : { status: "passed", message: "Every local import resolves" };
    },
  );
}

/**
 * Packages the code imports that package.json does not declare.
 *
 * The preview resolves them anyway when they happen to be installed, so this
 * is invisible until someone exports the project and `npm install` leaves
 * them out. A warning rather than a blocker: the export step adds anything
 * still missing, but at "latest", which is not a version anyone chose.
 */
export async function checkDependencies(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "dependencies", category: "static", name: "Dependencies declared", severity: "warning" },
    async () => {
      const raw = await readOrNull(target.sandbox, "/home/user/package.json");
      if (raw === null) return { status: "failed", message: "package.json is missing", severity: "blocking" };
      let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      try {
        pkg = JSON.parse(raw);
      } catch {
        return { status: "skipped", message: "package.json is not valid JSON - see the config check", skippedReason: "invalid package.json" };
      }
      const missing = missingDependencies(target.files, pkg);
      return missing.length
        ? {
            status: "failed",
            message: `Imported but not declared in package.json: ${missing.join(", ")}`,
            evidence: [{ kind: "text", text: missing.join("\n") }],
          }
        : { status: "passed", message: "Every imported package is declared" };
    },
  );
}

/**
 * JSON with comments and trailing commas, as tsconfig allows.
 *
 * Stripped by walking the text, not by regex: tsconfig's own "@/*" path alias
 * contains "/*", and a regex that does not know it is inside a string eats
 * everything up to the next "*\/" and reports valid config as broken.
 */
export function parseJsonc(raw: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += next ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export async function checkConfig(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "config", category: "static", name: "Project configuration is valid", severity: "blocking" },
    async () => {
      const problems: string[] = [];
      const pkg = await readOrNull(target.sandbox, "/home/user/package.json");
      if (pkg === null) problems.push("package.json is missing");
      else {
        try {
          const parsed = JSON.parse(pkg) as { scripts?: Record<string, string>; dependencies?: Record<string, string> };
          if (!parsed.dependencies?.next) problems.push("package.json does not depend on next");
          if (!parsed.scripts?.build) problems.push('package.json has no "build" script');
        } catch (e) {
          problems.push(`package.json is not valid JSON: ${(e as Error).message}`);
        }
      }
      const tsconfig = await readOrNull(target.sandbox, "/home/user/tsconfig.json");
      if (tsconfig === null) problems.push("tsconfig.json is missing");
      else {
        try {
          parseJsonc(tsconfig);
        } catch (e) {
          problems.push(`tsconfig.json is not valid: ${(e as Error).message}`);
        }
      }
      return problems.length
        ? { status: "failed", message: problems.join("; "), evidence: [{ kind: "text", text: problems.join("\n") }] }
        : { status: "passed", message: "package.json and tsconfig.json are valid" };
    },
  );
}

const ENV_REF = /process\.env\.([A-Z][A-Z0-9_]*)/g;
const BUILTIN_ENV = new Set(["NODE_ENV", "NEXT_RUNTIME", "PORT", "VERCEL", "VERCEL_URL", "CI"]);

/** Variable names declared in a dotenv-format file. */
export function envNames(raw: string | null): Set<string> {
  const out = new Set<string>();
  for (const line of (raw ?? "").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * Environment variables the code reads.
 *
 * Two questions: is every one documented in .env.example, so whoever runs the
 * export knows to set it; and is every required one actually set for the
 * preview, without which the app 500s on its first request for reasons the
 * page cannot show.
 */
export async function checkEnv(target: VerifyTarget): Promise<CheckResult> {
  return timed(
    { id: "env", category: "static", name: "Environment variables documented and set", severity: "warning" },
    async () => {
      const used = new Set<string>();
      for (const [file, content] of Object.entries(target.files)) {
        if (!CODE_FILE.test(file)) continue;
        for (const m of content.matchAll(ENV_REF)) if (!BUILTIN_ENV.has(m[1])) used.add(m[1]);
      }
      const declared = (target.appSpec?.env ?? []).filter((v) => v.required).map((v) => v.name);
      for (const name of declared) used.add(name);

      if (!used.size) {
        return { status: "passed", message: "The code reads no environment variables" };
      }

      const example = envNames(await readOrNull(target.sandbox, "/home/user/.env.example"));
      const set = new Set([
        ...envNames(await readOrNull(target.sandbox, "/home/user/.env")),
        ...envNames(await readOrNull(target.sandbox, "/home/user/.env.local")),
      ]);

      const undocumented = [...used].filter((n) => !example.has(n));
      const unsetRequired = declared.filter((n) => !set.has(n));
      const specVars = new Map((target.appSpec?.env ?? []).map((v) => [v.name, v]));
      // Unset with a safe local default (a SQLite path): the preview is broken, and fixably so.
      const fillable = unsetRequired.filter((n) => {
        const v = specVars.get(n);
        return v && !v.secret && v.example;
      });
      // Unset and only the user can supply it (an API key): reported, not blocking.
      const userSupplied = unsetRequired.filter((n) => !fillable.includes(n));
      const lines = [
        ...undocumented.map((n) => `${n} is read by the code but not listed in .env.example`),
        ...fillable.map((n) => `${n} is required but not set for the preview (.env)`),
        ...userSupplied.map((n) => `${n} is required but not set for the preview (.env) - it needs a value only you can provide`),
      ];
      if (!lines.length) {
        return { status: "passed", message: `${used.size} variable(s) documented in .env.example` };
      }
      return {
        status: "failed",
        severity: fillable.length ? "blocking" : "warning",
        message: lines[0] + (lines.length > 1 ? ` (+${lines.length - 1} more)` : ""),
        evidence: [{ kind: "text", text: lines.join("\n") }],
      };
    },
  );
}

/** A prescriptive spec's assets, ids and keyframes must actually be in the files. */
export async function checkSpecCoverage(target: VerifyTarget): Promise<CheckResult> {
  const base = { id: "spec-coverage", category: "spec" as const, name: "Spec requirements implemented", severity: "blocking" as const };
  if (!target.prescriptiveSpec) return skipped({ ...base, severity: "info" }, "Not a prescriptive spec");
  return timed(base, async () => {
    const missing = missingFromSpec(target.prescriptiveSpec!, target.files);
    return missing.length
      ? {
          status: "failed",
          message: `The spec names ${missing.length} thing(s) none of the files contain`,
          evidence: [{ kind: "text", text: missing.slice(0, 40).join("\n") }],
        }
      : { status: "passed", message: "Every mechanically checkable spec requirement is present" };
  });
}
