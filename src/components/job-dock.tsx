"use client";

import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2Icon, CircleStopIcon, Loader2Icon, Maximize2Icon, XCircleIcon, XIcon } from "lucide-react";

import { dismissJob, rememberTab, restoreJob, useMinimizedJobs } from "@/lib/minimized-jobs";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Running and minimised jobs, docked at the bottom right of every page.
 *
 * A build runs on the server whatever the browser does, so leaving its page -
 * to start another, to chat, to read settings - never stopped it; it only
 * made it invisible. Each card shows where a job is, and opening it goes back
 * to the project on the tab it was minimised from. A job that was minimised
 * stays until it is opened or dismissed, so its card can say how it ended;
 * one that was simply left shows only while it runs.
 */

const MODE_LABEL: Record<string, string> = { website: "Website", repo: "Repo", chat: "Chat" };

export function JobDock() {
  const { isSignedIn } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const trpc = useTRPC();
  const minimized = useMinimizedJobs();

  const { data: jobs } = useQuery({
    ...trpc.jobs.dock.queryOptions({ minimized: minimized.map((j) => j.id) }),
    enabled: Boolean(isSignedIn),
    retry: false,
    // Fast while something is moving, slow when it is all settled.
    refetchInterval: (query) => ((query.state.data ?? []).some((j) => j.running) ? 2500 : 15_000),
  });

  // The project on screen needs no card; it is right there.
  const viewing = /^\/projects\/([^/?#]+)/.exec(pathname ?? "")?.[1] ?? null;
  const minimizedIds = new Set(minimized.map((j) => j.id));
  const cards = (jobs ?? [])
    .filter((j) => j.id !== viewing && (j.running || minimizedIds.has(j.id)))
    .sort((a, b) => Number(b.running) - Number(a.running))
    .slice(0, 4);

  if (!isSignedIn || !cards.length) return null;

  const open = (id: string) => {
    const job = restoreJob(id);
    rememberTab(id, job?.tab);
    router.push(`/projects/${id}`);
  };

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[300px] max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {cards.map((job) => {
        const done = !job.running;
        const pct = job.progress ? Math.round((job.progress.turn / Math.max(1, job.progress.max)) * 100) : null;
        const status = job.running
          ? job.background
            ? "Result ready - full checks running"
            : job.stage ?? "Working"
          : job.outcome === "RESULT"
            ? "Finished"
            : job.outcome === "ERROR"
              ? "Finished with problems"
              : job.outcome === "CANCELLED"
                ? "Stopped"
                : "Waiting";
        return (
          <div
            key={job.id}
            className="pointer-events-auto group relative overflow-hidden rounded-xl border bg-popover/95 text-popover-foreground shadow-lg backdrop-blur animate-in slide-in-from-right-4 fade-in"
          >
            <button
              type="button"
              onClick={() => open(job.id)}
              className="flex w-full items-start gap-2.5 p-3 pr-8 text-left hover:bg-accent/40"
              aria-label={`Open ${job.name}`}
            >
              <span className="mt-0.5 flex-none">
                {job.running ? (
                  <Loader2Icon className="size-4 animate-spin text-primary" />
                ) : job.outcome === "RESULT" ? (
                  <CheckCircle2Icon className="size-4 text-emerald-400" />
                ) : job.outcome === "CANCELLED" ? (
                  <CircleStopIcon className="size-4 text-muted-foreground" />
                ) : (
                  <XCircleIcon className="size-4 text-destructive" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{job.name}</span>
                  <span className="flex-none rounded bg-muted px-1 text-[10px] text-muted-foreground">{MODE_LABEL[job.mode] ?? job.mode}</span>
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {status}
                  {job.running && job.progress && !job.background ? ` · turn ${job.progress.turn}/${job.progress.max}` : ""}
                </span>
                {done && <span className="mt-1 block text-[11px] text-primary">Open to see it</span>}
              </span>
              <Maximize2Icon className="mt-0.5 size-3.5 flex-none text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
            {minimizedIds.has(job.id) && (
              <button
                type="button"
                aria-label={`Dismiss ${job.name}`}
                title={job.running ? "Hide (it keeps running)" : "Dismiss"}
                onClick={() => dismissJob(job.id)}
                className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
            {job.running && (
              <div className="h-0.5 w-full bg-muted">
                <div
                  className={cn("h-full bg-primary transition-[width] duration-500", pct === null && "w-1/3 animate-pulse")}
                  style={pct === null ? undefined : { width: `${Math.max(4, pct)}%` }}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
