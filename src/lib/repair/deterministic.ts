import type { AppSpec } from "@/lib/app-spec/schema";
import { ensureLayoutStyles } from "@/lib/file-content";
import type { Finding } from "@/lib/verification/types";

/**
 * Repairs that need no model.
 *
 * Each one fixes a failure whose cause and cure are both certain from the
 * evidence: a root layout that lost its stylesheet import, a variable the code
 * reads that .env.example does not document, a package that is installed and
 * imported but missing from package.json. Anything less certain goes to the
 * repair agent - and nothing here ever installs a package, since a name taken
 * from generated code is exactly how a typosquat gets in.
 */

export interface FixSandbox {
  files: {
    read(p: string): Promise<string>;
    write(p: string, c: string): Promise<unknown>;
  };
}

export function isDeterministic(f: Finding): boolean {
  if (f.class === "stylesheet") return true;
  if (f.class === "missing-env") return true;
  return f.class === "missing-dependency" && f.checkId === "dependencies";
}

const readOr = async (s: FixSandbox, p: string) => {
  try {
    return await s.files.read(p);
  } catch {
    return null;
  }
};

export interface DeterministicResult {
  changed: string[];
  notes: string[];
  /** Findings this could not fix after all, so the agent can have them. */
  unfixed: Finding[];
}

export async function applyDeterministicFixes(
  sandbox: FixSandbox,
  findings: Finding[],
  ctx: { appSpec?: AppSpec | null },
): Promise<DeterministicResult> {
  const changed = new Set<string>();
  const notes: string[] = [];
  const unfixed: Finding[] = [];

  for (const f of findings) {
    if (f.class === "stylesheet") {
      const layout = await readOr(sandbox, "app/layout.tsx");
      if (layout === null) {
        unfixed.push(f);
        continue;
      }
      const fixed = ensureLayoutStyles("app/layout.tsx", layout);
      if (fixed.repaired) {
        await sandbox.files.write("app/layout.tsx", fixed.content);
        changed.add("app/layout.tsx");
        notes.push('Restored `import "./globals.css"` in app/layout.tsx');
      } else {
        // The import is there; the stylesheet itself is failing. Not ours to guess.
        unfixed.push(f);
      }
      continue;
    }

    if (f.class === "missing-env") {
      const text = f.evidence ?? f.message;
      const undocumented = [...text.matchAll(/^([A-Z][A-Z0-9_]*) is read by the code but not listed in \.env\.example/gm)].map((m) => m[1]);
      const unset = [...text.matchAll(/^([A-Z][A-Z0-9_]*) is required but not set for the preview/gm)].map((m) => m[1]);

      if (undocumented.length) {
        const example = (await readOr(sandbox, ".env.example")) ?? "";
        const add = undocumented.filter((n) => !new RegExp(`^\\s*${n}\\s*=`, "m").test(example));
        if (add.length) {
          const spec = new Map((ctx.appSpec?.env ?? []).map((v) => [v.name, v]));
          const lines = add.map((n) => {
            const v = spec.get(n);
            return `${v?.description ? `# ${v.description}\n` : ""}${n}=${v && !v.secret ? v.example : ""}`;
          });
          await sandbox.files.write(".env.example", `${example.trimEnd()}${example.trim() ? "\n\n" : ""}${lines.join("\n")}\n`);
          changed.add(".env.example");
          notes.push(`Documented ${add.join(", ")} in .env.example`);
        }
      }

      const cannot: string[] = [];
      if (unset.length) {
        const env = (await readOr(sandbox, ".env")) ?? "";
        const spec = new Map((ctx.appSpec?.env ?? []).map((v) => [v.name, v]));
        const add: string[] = [];
        for (const n of unset) {
          const v = spec.get(n);
          // A secret is never invented. A non-secret with a documented local
          // default (a SQLite path) can be filled in for the preview.
          if (v && !v.secret && v.example) add.push(`${n}=${v.example}`);
          else cannot.push(n);
        }
        if (add.length) {
          await sandbox.files.write(".env", `${env.trimEnd()}${env.trim() ? "\n" : ""}${add.join("\n")}\n`);
          changed.add(".env");
          notes.push(`Set ${add.map((l) => l.split("=")[0]).join(", ")} for the preview from documented defaults`);
        }
      }
      if (cannot.length) {
        notes.push(`Cannot set ${cannot.join(", ")} automatically - a value must come from you (see .env.example)`);
        unfixed.push(f);
      }
      continue;
    }

    if (f.class === "missing-dependency" && f.checkId === "dependencies") {
      const raw = await readOr(sandbox, "package.json");
      if (raw === null) {
        unfixed.push(f);
        continue;
      }
      const names = (f.evidence ?? "").split("\n").map((s) => s.trim()).filter((s) => /^(@[\w.-]+\/)?[\w.-]+$/.test(s));
      let pkg: { dependencies?: Record<string, string> };
      try {
        pkg = JSON.parse(raw);
      } catch {
        unfixed.push(f);
        continue;
      }
      const declared: string[] = [];
      for (const name of names) {
        // Only what is already installed: its version is read, never guessed.
        const installed = await readOr(sandbox, `node_modules/${name}/package.json`);
        if (!installed) continue;
        try {
          const version = (JSON.parse(installed) as { version?: string }).version;
          if (!version) continue;
          pkg.dependencies = { ...(pkg.dependencies ?? {}), [name]: `^${version}` };
          declared.push(`${name}@^${version}`);
        } catch {
          // Unreadable manifest; leave it to the export's fallback.
        }
      }
      if (declared.length) {
        await sandbox.files.write("package.json", JSON.stringify(pkg, null, 2) + "\n");
        changed.add("package.json");
        notes.push(`Declared ${declared.join(", ")} in package.json`);
      }
      if (declared.length < names.length) unfixed.push(f);
      continue;
    }

    unfixed.push(f);
  }

  return { changed: [...changed], notes, unfixed };
}
