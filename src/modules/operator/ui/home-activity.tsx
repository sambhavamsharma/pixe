"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Plus } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";

import { useTRPC } from "@/trpc/client";
import { operatorTypeName } from "../spec";
import { OperatorAvatar } from "./avatar";
import styles from "./studio.module.css";

const phases: Record<string, string> = {
  paused: "Paused", platformStopped: "Platform stop", suspended: "Suspended", pending: "Pending review",
  stopped: "Stopped", underReview: "Under review",
  verified: "Verified", recommended: "Recommendation ready", observed: "Review complete", escalated: "Needs attention",
  dismissed: "Dismissed", rejected: "Rejected", cancelled: "Cancelled", changesRequested: "Changes requested", expired: "Expired", retracted: "Retracted",
};

export function OperatorHomeActivity() {
  const trpc = useTRPC();
  const { data, isPending, isError } = useQuery(trpc.operator.homeActivity.queryOptions(undefined, { refetchInterval: 4000, retry: false }));
  if (isPending || isError) return null;
  return <section aria-label="Operator activity" className={styles.rail}>
    <Link href="/operators" className="shrink-0 text-xs font-semibold hover:underline">Operators</Link>
    {!data.length ? <Link href="/operators/hire" className="ml-auto inline-flex items-center gap-1 p-2 text-xs font-medium hover:underline"><Plus className="size-3.5" aria-hidden /> Hire an Operator</Link> :
      <ul className={styles.railList}>
        {data.map(({ id, name, avatar, kind, status, project, work }) => {
          const running = status === "active" || status === "shadow";
          const working = running && work?.status === "working";
          const label = running ? work?.status === "working" ? "Working" : work?.status === "awaiting" ? "Needs approval" :
            work?.pdf ? phases[work.status] ?? "Work complete" : work ? "Queued" : status === "shadow" ? "Shadow" : "Idle" : phases[status] ?? status;
          return <li key={id}>
            <Popover.Root>
              <Popover.Trigger className={styles.operatorButton} aria-label={`${name}, ${label}`}>
                <OperatorAvatar avatar={avatar} active={working} />
                <span className="grid min-w-0 gap-0.5">
                  <span className="max-w-28 truncate font-semibold">{name}</span>
                  <span className="flex items-center gap-1 opacity-80"><span aria-hidden className={`size-1.5 rounded-full ${working ? "bg-emerald-500" : "bg-current opacity-40"}`} />{label}</span>
                </span>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content side="top" sideOffset={9} collisionPadding={12} aria-label={`${name} activity`} className={`${styles.bubble} z-50 w-[min(18rem,calc(100vw-1.5rem))] p-4`}>
                  <Popover.Arrow className={styles.bubbleArrow} />
                  <div className="flex items-center gap-2">
                    <OperatorAvatar avatar={avatar} active={working} />
                    <div className="min-w-0"><p className="break-words text-sm font-semibold">{name}</p><p className="text-xs text-[#655478]">{operatorTypeName(kind)} · {project}</p></div>
                  </div>
                  <div aria-live="polite" className="mt-3 space-y-1 rounded-xl bg-[#eadcf49c] px-3 py-2.5 text-xs">
                    <p className="font-semibold">{label}</p>
                    <p className="break-words">{work?.title ?? "No open assignment."}</p>
                    {working && <p className="text-[#655478]">{work.action ?? "Preparing the next checkpoint"}</p>}
                  </div>
                  <Link className="mt-3 inline-flex items-center gap-1 text-xs font-semibold hover:underline" href={`/operators/${id}${work ? `?tab=work&item=${work.id}` : ""}`}>
                    Open Operator <ArrowUpRight className="size-3.5" aria-hidden />
                  </Link>
                  {work && <Link className="mt-3 ml-4 inline-flex text-xs font-semibold hover:underline" href={`/operators/${id}/work/${work.id}`}>Work receipt</Link>}
                  {work?.pdf && <a className="mt-3 block w-fit text-xs font-semibold hover:underline" href={`/api/operators/${id}/work/${work.id}/pdf`}>Download PDF</a>}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </li>;
        })}
      </ul>}
  </section>;
}
