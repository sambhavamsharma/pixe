import { createRequire } from "node:module";
import path from "node:path";

/**
 * A syntax check at the moment a file is written.
 *
 * A file with an unclosed brace or a stray JSX tag used to be found by
 * verifyApp - a type-check and a render, minutes on this machine and a whole
 * model turn - and only after the agent had moved on to the next file. The
 * TypeScript parser finds it in milliseconds, so the write is refused with the
 * line and the message, and the agent fixes it in the same breath. Syntax
 * only: types need the whole project and stay verifyApp's job.
 *
 * TypeScript is loaded at run time, not imported: it is a development
 * dependency, and an import would pull the whole compiler into the server
 * bundle. Where it cannot be loaded the check reports nothing.
 */

type TS = typeof import("typescript");
let ts: TS | null | undefined;

function loadTs(): TS | null {
  if (ts !== undefined) return ts;
  try {
    ts = createRequire(path.join(process.cwd(), "package.json"))("typescript") as TS;
  } catch {
    ts = null;
  }
  return ts;
}

const CODE = /\.(tsx?|jsx?|mjs|cjs)$/i;

export function syntaxErrors(filePath: string, content: string, max = 5): string[] {
  if (!CODE.test(filePath)) return [];
  const t = loadTs();
  if (!t) return [];
  const out = t.transpileModule(content, {
    fileName: filePath,
    reportDiagnostics: true,
    compilerOptions: { jsx: t.JsxEmit.Preserve, target: t.ScriptTarget.ES2022, module: t.ModuleKind.ESNext },
  });
  return (out.diagnostics ?? []).slice(0, max).map((d) => {
    const message = t.flattenDiagnosticMessageText(d.messageText, " ");
    if (d.file && d.start != null) {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      return `line ${line + 1}:${character + 1} ${message}`;
    }
    return message;
  });
}
