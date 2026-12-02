import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * A backspace character where "\b" was meant silently broke two regular
 * expressions (one stopped the repo editor from ever seeing the files its
 * plan named). Editors do not show these characters, and the code still
 * compiles, so only a scan finds them.
 */
const ROOT = path.resolve(__dirname, "..");
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "generated" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx|md)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("source files", () => {
  it("contain no invisible control characters", () => {
    const found: string[] = [];
    for (const file of sourceFiles(ROOT)) {
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (CONTROL.test(line)) found.push(`${path.relative(ROOT, file)}:${i + 1}`);
        });
    }
    expect(found).toEqual([]);
  });
});
