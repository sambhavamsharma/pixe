"use client";

import { Fragment, type ReactNode } from "react";
import { DownloadIcon } from "lucide-react";

/**
 * A chat reply with what the chat teams put in it (src/agent/chat/):
 *
 *   [[chart:<run>/out/<file>.svg]]   a chart the data analyst's re-run drew
 *   [[file:<run>/<file>]]            a script or document to download
 *   [S2] / [D4]                      citation markers, set small
 *   *(unverified)*                   a sentence the claim check could not find
 *                                    in its source, in the warning colour
 *   # / ## headings, --- rules, and links
 *   **bold**, `code`, - / 1. lists, ``` fenced blocks - the Markdown every
 *                                    model writes, which used to show as
 *                                    literal asterisks and backticks
 *
 * Everything else is shown as the plain text it is. Built from React elements
 * only - never HTML from the reply - so nothing a model writes can inject
 * markup. Files come from the owner-checked /api/chat-files route; nothing in
 * a reply can name another project's files or any other path (the route
 * refuses them).
 */

const TOKEN = /(\[\[(?:chart|file):[A-Za-z0-9_\/.-]+\]\]|\[[SD]\d+\]|\*\(unverified\)\*|https?:\/\/[^\s)\]`]+|\*\*[^*\n]+\*\*|`[^`\n]+`)/g;

function inline(text: string, projectId: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (t.startsWith("[[file:")) {
      const p = t.slice(7, -2);
      out.push(
        <a key={k} href={`/api/chat-files/${projectId}/${p}`} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs no-underline hover:bg-muted" download>
          <DownloadIcon className="size-3" />
          {p.slice(p.lastIndexOf("/") + 1)}
        </a>,
      );
    } else if (t.startsWith("[[chart:")) {
      out.push(t);
    } else if (/^\[[SD]\d+\]$/.test(t)) {
      out.push(
        <sup key={k} className="text-[10px] font-medium text-muted-foreground">
          {t}
        </sup>,
      );
    } else if (t.startsWith("**") && t.endsWith("**") && t.length > 4) {
      out.push(
        <strong key={k} className="font-semibold">
          {inline(t.slice(2, -2), projectId, k)}
        </strong>,
      );
    } else if (t.startsWith("`")) {
      out.push(
        <code key={k} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
          {t.slice(1, -1)}
        </code>,
      );
    } else if (t === "*(unverified)*") {
      out.push(
        <span key={k} className="text-xs text-amber-700 dark:text-amber-400" title="The claim check could not find this in the source it cites">
          (unverified)
        </span>,
      );
    } else {
      out.push(
        <a key={k} href={t} target="_blank" rel="noreferrer noopener" className="break-all underline underline-offset-2">
          {t}
        </a>,
      );
    }
    last = m.index! + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function hasRichContent(content: string): boolean {
  return /\[\[(chart|file):|\[[SD]\d+\]|^#{1,3} |^---$|\*\*[^*\n]+\*\*|`|^\s*([-*]|\d+\.) /m.test(content);
}

/** The reply's lines, with each ``` fenced block folded into one entry. */
export function replyBlocks(content: string): Array<string | { code: string; lang: string }> {
  const out: Array<string | { code: string; lang: string }> = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(lines[i]);
    if (!fence) {
      out.push(lines[i]);
      continue;
    }
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) body.push(lines[j++]);
    out.push({ code: body.join("\n"), lang: fence[1] });
    i = j; // past the closing fence, or the end for a block left open
  }
  return out;
}

export function RichReply({ content, projectId }: { content: string; projectId: string }) {
  return (
    <div className="flex flex-col gap-1">
      {replyBlocks(content).map((line, n) => {
        if (typeof line !== "string") {
          return (
            <pre key={n} className="my-1 overflow-x-auto whitespace-pre rounded-md border bg-muted/50 p-3 font-mono text-[13px] leading-6">
              <code>{line.code}</code>
            </pre>
          );
        }
        const item = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line);
        if (item) {
          return (
            <p key={n} className="flex gap-2" style={{ paddingLeft: `${Math.min(item[1].length, 8) * 0.5}rem` }}>
              <span className="shrink-0 text-muted-foreground">{/\d/.test(item[2]) ? item[2] : "•"}</span>
              <span className="min-w-0 whitespace-pre-wrap">{inline(item[3], projectId, `li${n}`)}</span>
            </p>
          );
        }
        const chart = /^\s*\[\[chart:([A-Za-z0-9_\/.-]+\.svg)\]\]\s*$/.exec(line);
        if (chart) {
          return (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={n}
              src={`/api/chat-files/${projectId}/${chart[1]}`}
              alt="Chart drawn from your data"
              className="my-2 w-full max-w-2xl rounded-lg border bg-white"
            />
          );
        }
        if (/^---\s*$/.test(line)) return <hr key={n} className="my-2" />;
        const h = /^(#{1,3})\s+(.*)$/.exec(line);
        if (h) {
          return (
            <p key={n} className={h[1].length === 1 ? "mt-2 text-lg font-semibold" : "mt-2 font-semibold"}>
              {inline(h[2], projectId, `h${n}`)}
            </p>
          );
        }
        if (!line.trim()) return <div key={n} className="h-2" />;
        return <Fragment key={n}>{<p className="whitespace-pre-wrap">{inline(line, projectId, `l${n}`)}</p>}</Fragment>;
      })}
    </div>
  );
}
