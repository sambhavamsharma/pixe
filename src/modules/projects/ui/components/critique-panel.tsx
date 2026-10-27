"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2Icon, ImageIcon, UndoIcon, XCircleIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { useTRPC } from "@/trpc/client";
import { cn } from "@/lib/utils";

/**
 * What the Visual Critique Loop saw and said, round by round.
 *
 * The loop screenshots the site, asks a vision model to review it against the
 * Design Brief, and applies the fixes it names. All three used to be thrown
 * away, leaving one activity line ("Applying visual fixes - 3 issue(s)"), so
 * there was no way to tell a good review from a bad one - which matters most
 * for the part of the pipeline most in need of tuning.
 */

interface Props {
  projectId: string;
  /** Re-fetch while a run is going, since rounds appear during the build. */
  live: boolean;
}

const OUTCOME: Record<string, { label: string; icon: typeof CheckCircle2Icon; className: string }> = {
  approved: {
    label: "Approved",
    icon: CheckCircle2Icon,
    className: "text-emerald-600 dark:text-emerald-400",
  },
  applied: {
    label: "Fixes applied",
    icon: CheckCircle2Icon,
    className: "text-sky-600 dark:text-sky-400",
  },
  reverted: {
    label: "Reverted — broke the build",
    icon: UndoIcon,
    className: "text-amber-600 dark:text-amber-400",
  },
  failed: {
    label: "Refinement failed",
    icon: XCircleIcon,
    className: "text-destructive",
  },
  pending: {
    label: "In progress",
    icon: ImageIcon,
    className: "text-muted-foreground",
  },
};

const SEVERITY: Record<string, string> = {
  high: "border-destructive/40 text-destructive",
  medium: "border-amber-500/40 text-amber-600 dark:text-amber-400",
  low: "border-muted-foreground/30 text-muted-foreground",
};

export function CritiquePanel({ projectId, live }: Props) {
  const trpc = useTRPC();
  const [open, setOpen] = useState<string | null>(null);

  const { data: rounds } = useQuery({
    ...trpc.projects.critiqueRounds.queryOptions({ projectId }),
    refetchInterval: live ? 3000 : false,
  });

  if (!rounds?.length) return null;

  return (
    <div className="border-t">
      <div className="flex items-center gap-x-2 px-3 py-2">
        <span className="text-xs font-medium">Visual review</span>
        <span className="text-xs text-muted-foreground">
          {rounds.length} round{rounds.length === 1 ? "" : "s"}
        </span>
      </div>

      <div className="flex gap-3 overflow-x-auto px-3 pb-3">
        {rounds.map((round) => {
          const outcome = OUTCOME[round.outcome] ?? OUTCOME.pending;
          const Icon = outcome.icon;
          const isOpen = open === round.id;

          return (
            <div
              key={round.id}
              className={cn(
                "w-56 shrink-0 rounded-lg border bg-card transition-colors",
                isOpen && "ring-1 ring-ring",
              )}
            >
              <button
                type="button"
                onClick={() => setOpen(isOpen ? null : round.id)}
                className="w-full text-left"
                aria-expanded={isOpen}
              >
                {round.screenshot ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/critiques/${round.screenshot}`}
                    alt={`What the reviewer saw in round ${round.round}`}
                    className="h-32 w-full rounded-t-lg border-b object-cover object-top"
                  />
                ) : (
                  <div className="flex h-32 items-center justify-center rounded-t-lg border-b bg-muted">
                    <ImageIcon className="size-5 text-muted-foreground" />
                  </div>
                )}

                <div className="space-y-1 p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Round {round.round}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {round.issues.length || "no"} issue
                      {round.issues.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className={cn("flex items-center gap-x-1 text-[11px]", outcome.className)}>
                    <Icon className="size-3" />
                    <span>{outcome.label}</span>
                  </div>
                </div>
              </button>

              {isOpen && (
                <div className="space-y-2 border-t p-2">
                  {round.issues.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      {round.verdict === "unreadable"
                        ? "The reviewer did not return a usable answer for this round."
                        : "Nothing to fix — the reviewer approved this."}
                    </p>
                  ) : (
                    round.issues.map((issue, i) => (
                      <div key={i} className="space-y-0.5">
                        <Badge
                          variant="outline"
                          className={cn("h-4 px-1 text-[10px]", SEVERITY[issue.severity])}
                        >
                          {issue.severity}
                        </Badge>
                        <p className="text-[11px] leading-snug">{issue.description}</p>
                        <p className="text-[11px] leading-snug text-muted-foreground">
                          Fix: {issue.fix}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
