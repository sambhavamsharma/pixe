"use client";

import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  FileEditIcon,
  FilePlusIcon,
  FolderTreeIcon,
  GitBranchIcon,
  Loader2Icon,
  RotateCwIcon,
  SearchIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { useTRPC } from "@/trpc/client";
import { cn } from "@/lib/utils";

interface Props {
  projectId: string;
}

const iconFor = (label: string) => {
  // A retry is a wait, not a step forward - it should not read as a tick.
  if (label.startsWith("Rate limited")) return RotateCwIcon;
  if (label === "Running checks") return Loader2Icon;
  if (label.startsWith("Wrote file")) return FilePlusIcon;
  if (label.startsWith("Searching")) return SearchIcon;
  if (label.startsWith("Listing")) return FolderTreeIcon;
  if (label.startsWith("Reading")) return FolderTreeIcon;
  if (label.startsWith("Edited")) return FileEditIcon;
  if (label.startsWith("Created")) return FilePlusIcon;
  if (label.startsWith("Running")) return TerminalIcon;
  if (label.startsWith("Repository")) return GitBranchIcon;
  if (label.startsWith("Checks failed")) return TriangleAlertIcon;
  return CheckIcon;
};

/**
 * Live trace of the running agent. Polls while a run is in flight so the user
 * can see real progress — which files are being read, edited and tested —
 * rather than a spinner with no information.
 */
/** "2m 10s", or "45s" - short enough to sit on one line. */
const humanise = (ms: number) => {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
};

export const AgentActivity = ({ projectId }: Props) => {
  const trpc = useTRPC();

  const { data: events } = useQuery({
    ...trpc.projects.activity.queryOptions({ projectId }),
    refetchInterval: 1500,
  });

  const { data: live } = useQuery({
    ...trpc.projects.liveFiles.queryOptions({ projectId }),
    refetchInterval: 1500,
  });

  if (!events?.length) return null;

  const latest = events[events.length - 1];
  const progress = live?.progress ?? null;
  const pct = progress
    ? Math.min(100, Math.round((progress.turn / progress.max) * 100))
    : 0;

  return (
    <div className="px-2 pb-4">
      <div className="rounded-lg border bg-sidebar/60 p-3">
        <div className="flex items-center gap-2 pb-2 text-xs font-medium text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" />
          <span>
            {latest.label.startsWith("Rate limited")
              ? latest.label
              : `Working — ${latest.label.toLowerCase()}`}
          </span>
        </div>

        {progress && (
          <div className="pb-2.5">
            <div className="flex items-baseline justify-between pb-1 text-[11px] text-muted-foreground">
              <span>
                Turn {progress.turn} of {progress.max}
              </span>
              {progress.turn >= progress.max ? (
                /* At the ceiling the projection is zero, and "up to 0s left"
                   next to a still-spinning header reads as stuck. */
                <span>finishing up</span>
              ) : (
                progress.etaMs !== null && (
                  /* Up to, not exactly: the loop stops as soon as the agent is
                     done, which is usually before its ceiling. */
                  <span>up to {humanise(progress.etaMs)} left</span>
                )
              )}
            </div>
            <div
              className="h-1 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Build progress"
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        <ol className="flex flex-col gap-1.5 max-h-64 overflow-y-auto">
          {events.map((event, i) => {
            const Icon = iconFor(event.label);
            const isLast = i === events.length - 1;
            return (
              <li
                key={event.id}
                className={cn(
                  "flex items-start gap-2 text-xs",
                  isLast ? "text-foreground" : "text-muted-foreground"
                )}
              >
                <Icon
                  className={cn(
                    "size-3.5 mt-[1px] shrink-0",
                    event.label.startsWith("Rate limited") && "text-amber-500 animate-spin",
                    event.label === "Checks failed" && "text-amber-500",
                    event.label === "Checks passed" && "text-emerald-500"
                  )}
                />
                <span className="min-w-0">
                  {event.label}
                  {event.detail && (
                    <span className="text-muted-foreground/70 font-mono ml-1.5 break-all">
                      {event.detail}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
};
