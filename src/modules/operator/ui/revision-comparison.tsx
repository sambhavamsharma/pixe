"use client";

import { useState } from "react";
import Image from "next/image";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Focus, Monitor, Smartphone } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { WorkReceipt } from "../server/receipt";
import type { HighlightBox } from "../server/visual-diff";
import { panel, selectClass } from "./shared";

type Comparison = NonNullable<WorkReceipt["comparison"]>;
type Device = "desktop" | "mobile";

export function RevisionComparison({ comparison, receiptApi }: { comparison: Comparison; receiptApi: string }) {
  const [device, setDevice] = useState<Device>("desktop");
  const [path, setPath] = useState(comparison.routes[0]?.path ?? "");
  const [showHighlights, setShowHighlights] = useState(true);
  const route = comparison.routes.find((item) => item.path === path) ?? comparison.routes[0];
  const cards = [
    { label: "Before", revision: comparison.beforeRevision, name: route?.before?.[device]?.name },
    { label: "After", revision: comparison.afterRevision, name: route?.after?.[device]?.name },
  ];
  const hasPair = cards.every(({ name }) => Boolean(name));
  const highlights = useQuery({
    queryKey: ["preview-highlights", receiptApi, route?.path, device, cards[0].name, cards[1].name],
    enabled: Boolean(route && hasPair && showHighlights),
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }): Promise<HighlightBox[] | null> => {
      const query = new URLSearchParams({ path: route!.path, device });
      const response = await fetch(`${receiptApi}/highlights?${query}`, { signal });
      if (!response.ok) throw new Error("Highlights unavailable");
      return (await response.json()).boxes;
    },
  });
  const boxes = showHighlights ? highlights.data ?? [] : [];

  return <section className={panel} aria-labelledby="compare-title" id="comparison">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><h2 id="compare-title" className="text-lg font-semibold">Before and after</h2>
        <p className="mt-1 text-sm text-muted-foreground">Captured views of the selected page at each revision.</p></div>
      <div className="flex items-center gap-2" role="group" aria-label="Preview size">
        <Button variant={device === "desktop" ? "secondary" : "ghost"} size="sm" aria-pressed={device === "desktop"} onClick={() => setDevice("desktop")}><Monitor aria-hidden /> Desktop</Button>
        <Button variant={device === "mobile" ? "secondary" : "ghost"} size="sm" aria-pressed={device === "mobile"} onClick={() => setDevice("mobile")}><Smartphone aria-hidden /> Mobile</Button>
      </div>
    </div>
    {comparison.notice && <p className="mt-3 text-sm text-muted-foreground">{comparison.notice}</p>}
    {route ? <>
      <div className="my-4 flex flex-wrap items-end justify-between gap-3">
        <label className="grid gap-1 text-sm font-medium">Page
          <select className={selectClass} value={route.path} onChange={(event) => setPath(event.target.value)}>
            {comparison.routes.map((item) => <option key={item.path} value={item.path}>{item.path}{item.changed ? " · Changed" : ""}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-4">
          {hasPair && <Button variant="outline" size="sm" aria-pressed={showHighlights} onClick={() => setShowHighlights((visible) => !visible)}><Focus className="text-red-500" aria-hidden /> Highlight changes</Button>}
          {route.liveHref && <a href={route.liveHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-primary underline underline-offset-4">Open current page <ArrowUpRight className="size-3.5" aria-hidden /></a>}
        </div>
      </div>
      {hasPair && showHighlights && <div aria-live="polite" className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
        <span className="size-3 shrink-0 rounded-sm border-2 border-red-500" aria-hidden />
        {highlights.isFetching ? "Comparing the captures…" : boxes.length ? `${boxes.length} ${boxes.length === 1 ? "area" : "areas"} highlighted. Matching numbers point to the same area in both views.` : highlights.data === null || highlights.isError ? "Highlights are unavailable for these captures." : "No visible changes detected in this view."}
      </div>}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {cards.map((card) => <figure key={card.label} className="min-w-0 overflow-hidden rounded-xl border bg-background">
          <figcaption className="flex items-center justify-between gap-2 border-b px-4 py-3 text-sm">
            <strong>{card.label}</strong><span className="text-muted-foreground">{card.revision === undefined ? "No revision captured" : `Revision ${card.revision}`}</span>
          </figcaption>
          {card.name ? <a className={`relative block ${device === "mobile" ? "mx-auto max-w-[390px]" : "w-full"}`} href={`${receiptApi}/capture/${card.name}`} target="_blank" rel="noreferrer" aria-label={`Open ${card.label.toLowerCase()} ${device} capture for ${route.path}`}>
            <Image src={`${receiptApi}/capture/${card.name}`} alt={`${card.label} · ${device} capture of ${route.path}`} width={device === "mobile" ? 390 : 1440} height={device === "mobile" ? 844 : 900} className="h-auto w-full" unoptimized />
            {boxes.map((box, index) => <span key={index} aria-hidden className="pointer-events-none absolute rounded-sm border-2 border-red-600 bg-red-600/10 shadow-[0_0_0_1px_rgba(255,255,255,0.8)]" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }}>
              <span className="absolute -top-2.5 -left-2 grid size-[18px] place-items-center rounded-full bg-red-700 text-[10px] leading-none font-bold text-white">{index + 1}</span>
            </span>)}
          </a> : <p className="px-4 py-12 text-center text-sm text-muted-foreground">No {device} capture for this page.</p>}
        </figure>)}
      </div>
    </> : <p className="mt-5 text-sm text-muted-foreground">There are no successful captures for this work yet.</p>}
  </section>;
}
