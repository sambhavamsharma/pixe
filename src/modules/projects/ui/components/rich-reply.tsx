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
 *
 * Everything else is shown as the plain text it is. Files come from the
 * owner-checked /api/chat-files route; nothing in a reply can name another
 * project's files or any other path (the route refuses them).
 */

const TOKEN = /(\[\[(?:chart|file):[A-Za-z0-9_\/.-]+\]\]|\[[SD]\d+\]|\*\(unverified\)\*|https?:\/\/[^\s)\]]+)/g;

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
  return /\[\[(chart|file):|\[[SD]\d+\]|^#{1,2} |^---$/m.test(content);
}

export function RichReply({ content, projectId }: { content: string; projectId: string }) {
  const lines = content.split("\n");
  return (
    <div className="flex flex-col gap-1">
      {lines.map((line, n) => {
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
