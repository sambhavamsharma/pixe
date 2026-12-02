/**
 * The replacement behind the repo editor's editFile tool.
 *
 * Two things it gets right that a plain `content.replace(oldText, newText)`
 * did not:
 *
 *  - Line endings. Git for Windows checks files out with CRLF, and models
 *    always write LF, so a perfectly correct edit to a two-line function was
 *    refused as "oldText was not found" (Pixe Bench, repo-feature). When the
 *    exact text is absent, the edit is retried in the file's own line ending,
 *    and the new text is written in that ending too.
 *  - Dollar signs. String.replace reads "$&", "$1" and "$$" in the
 *    replacement as patterns, so new code that contained them was silently
 *    changed. The replacement is inserted literally.
 */
export type EditResult =
  | { ok: true; content: string }
  | { ok: false; reason: "not-found" | "ambiguous"; count: number };

const count = (haystack: string, needle: string) => (needle ? haystack.split(needle).length - 1 : 0);

function replaceOnce(content: string, oldText: string, newText: string): string {
  const at = content.indexOf(oldText);
  return content.slice(0, at) + newText + content.slice(at + oldText.length);
}

export function applyEdit(content: string, oldText: string, newText: string): EditResult {
  const exact = count(content, oldText);
  if (exact === 1) return { ok: true, content: replaceOnce(content, oldText, newText) };
  if (exact > 1) return { ok: false, reason: "ambiguous", count: exact };

  // Not found as written: try again in the file's own line ending.
  if (content.includes("\r\n")) {
    const toCrlf = (s: string) => s.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    const oldCrlf = toCrlf(oldText);
    const n = count(content, oldCrlf);
    if (n === 1) return { ok: true, content: replaceOnce(content, oldCrlf, toCrlf(newText)) };
    if (n > 1) return { ok: false, reason: "ambiguous", count: n };
  } else if (oldText.includes("\r\n")) {
    const oldLf = oldText.replace(/\r\n/g, "\n");
    const n = count(content, oldLf);
    if (n === 1) return { ok: true, content: replaceOnce(content, oldLf, newText.replace(/\r\n/g, "\n")) };
    if (n > 1) return { ok: false, reason: "ambiguous", count: n };
  }
  return { ok: false, reason: "not-found", count: 0 };
}
