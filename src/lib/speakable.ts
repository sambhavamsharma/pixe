/**
 * The part of a reply worth hearing when it is read aloud (voice.tsx): the
 * prose, without chart and file markers, citation markers, links, markdown
 * symbols, or the "Sources" / "References" / "Checked" footer - nobody wants
 * a URL read to them. Pure, so it is tested without a browser.
 */
export function speakableText(content: string): string {
  const body = content.split(/\n(?:Sources|References):\n|\n---\n/)[0];
  return body
    .replace(/\[\[(?:chart|file):[^\]]+\]\]/g, " ")
    .replace(/\[[SD]\d+\]/g, "")
    .replace(/\*\(unverified\)\*/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>]/g, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4_000);
}
