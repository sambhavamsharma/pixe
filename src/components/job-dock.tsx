"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2Icon, CircleStopIcon, Loader2Icon, Maximize2Icon, XCircleIcon, XIcon } from "lucide-react";

import { useIsSignedIn } from "@/lib/auth-client";
import { dismissJob, rememberTab, restoreJob, useMinimizedJobs } from "@/lib/minimized-jobs";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Notifications at the bottom right of every page: a provider problem first
 * (src/components/key-health-banner.tsx), then running and minimised jobs.
 * One column, so neither covers the other - nor the composer on the left, nor
 * the preview's selection panel, which keeps clear of this column.
 */
export function NotificationArea({ children }: { children: React.ReactNode }) {
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[300px] max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {children}
    </div>
  );
}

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

const OUTCOME_LABEL: Record<string, string> = {
  RESULT: "Finished",
  PARTIAL: "Partly built - press Continue to finish",
  ERROR: "Finished with problems",
  CANCELLED: "Stopped",
  QUESTION: "Needs your answer",
};

/**
 * Asks once whether finished jobs may notify - from a click, since browsers
 * ignore a permission request nobody asked for. Called when a job is minimised.
 */
export function askToNotify() {
  if (typeof Notification === "undefined" || Notification.permission !== "default") return;
  void Notification.requestPermission().catch(() => {});
}

/**
 * A system notification for a job that finished while the person was
 * elsewhere - another tab, another window. Clicking it comes back to the job.
 * Nothing when the page is in front and the dock already says so.
 */
function notifyFinished(job: { id: string; name: string; outcome: string | null }, open: (id: string) => void) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  const n = new Notification(`${job.name.slice(0, 60)}`, {
    body: job.outcome ? OUTCOME_LABEL[job.outcome] ?? "Finished" : "Finished - open Pixe to see it",
    tag: `pixe-job-${job.id}`,
    icon: "/logo.png",
  });
  n.onclick = () => {
    window.focus();
    open(job.id);
    n.close();
  };
}

export function JobDock() {
  const isSignedIn = useIsSignedIn();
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

  const open = (id: string) => {
    const job = restoreJob(id);
    rememberTab(id, job?.tab);
    router.push(`/projects/${id}`);
  };

  /*
   * Which jobs were running at the last poll, so the moment one stops can be
   * noticed - including one that was not minimised and so drops out of the
   * list as soon as it ends.
   */
  const wasRunning = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!jobs) return;
    const now = new Map(jobs.filter((j) => j.running).map((j) => [j.id, j.name]));
    for (const [id, name] of wasRunning.current) {
      if (now.has(id)) continue;
      const finished = jobs.find((j) => j.id === id);
      notifyFinished({ id, name, outcome: finished?.outcome ?? null }, open);
    }
    wasRunning.current = now;
    // open is stable enough for a notification click; re-running on it would re-notify.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  // The project on screen needs no card; it is right there.
  const viewing = /^\/projects\/([^/?#]+)/.exec(pathname ?? "")?.[1] ?? null;
  const minimizedIds = new Set(minimized.map((j) => j.id));
  const cards = (jobs ?? [])
    .filter((j) => j.id !== viewing && (j.running || minimizedIds.has(j.id)))
    .sort((a, b) => Number(b.running) - Number(a.running))
    .slice(0, 4);

  if (!isSignedIn || !cards.length) return null;

  return (
    <>
      {cards.map((job) => {
        const done = !job.running;
        const pct = job.progress ? Math.round((job.progress.turn / Math.max(1, job.progress.max)) * 100) : null;
        const status = job.running
          ? job.waitingForWorker
            ? "Waiting for the worker to start"
            : job.background
              ? "Result ready - full checks running"
              : job.stage ?? "Working"
          : job.outcome
            ? OUTCOME_LABEL[job.outcome] ?? "Finished"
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
                ) : job.outcome === "RESULT" || job.outcome === "PARTIAL" ? (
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
    </>
  );
}
