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
export const AgentActivity = ({ projectId }: Props) => {
  const trpc = useTRPC();

  const { data: events } = useQuery({
    ...trpc.projects.activity.queryOptions({ projectId }),
    refetchInterval: 1500,
  });

  if (!events?.length) return null;

  const latest = events[events.length - 1];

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
