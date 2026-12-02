import { describe, expect, it } from "vitest";

import { applyEdit } from "./text-edit";

describe("applyEdit", () => {
  it("replaces text that appears exactly once", () => {
    expect(applyEdit("a = 1;\nb = 2;\n", "b = 2;", "b = 3;")).toEqual({ ok: true, content: "a = 1;\nb = 3;\n" });
  });

  it("accepts an LF edit to a CRLF file and keeps the file's CRLF endings (Pixe Bench, repo-feature)", () => {
    const file = 'function shout(s) {\r\n  return s.toUpperCase() + "!";\r\n}\r\n\r\nmodule.exports = { shout };\r\n';
    const oldText = 'function shout(s) {\n  return s.toUpperCase() + "!";\n}\n\nmodule.exports = { shout };';
    const newText =
      'function shout(s) {\n  return s.toUpperCase() + "!";\n}\n\nfunction capitalize(s) {\n  return s.charAt(0).toUpperCase() + s.slice(1);\n}\n\nmodule.exports = { shout, capitalize };';
    const out = applyEdit(file, oldText, newText);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.content).toContain("function capitalize(s) {\r\n  return s.charAt(0)");
    expect(out.content).toContain("module.exports = { shout, capitalize };\r\n");
    expect(out.content).not.toMatch(/[^\r]\n/);
  });

  it("accepts a CRLF edit to an LF file", () => {
    expect(applyEdit("x\ny\n", "x\r\ny", "x\r\nz")).toEqual({ ok: true, content: "x\nz\n" });
  });

  it("inserts dollar signs literally", () => {
    const out = applyEdit("const price = 0;", "0", "`$${amount}` + '$&' + '$1'");
    expect(out).toEqual({ ok: true, content: "const price = `$${amount}` + '$&' + '$1';" });
  });

  it("refuses text that is missing or appears more than once", () => {
    expect(applyEdit("a\na\n", "a", "b")).toEqual({ ok: false, reason: "ambiguous", count: 2 });
    expect(applyEdit("a\n", "zzz", "b")).toEqual({ ok: false, reason: "not-found", count: 0 });
  });
});
