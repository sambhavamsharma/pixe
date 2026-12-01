"use client";

import { useSyncExternalStore } from "react";

/**
 * Jobs the user minimised: the project keeps running on the server, its page
 * is left, and a card in the dock (src/components/job-dock.tsx) follows it
 * until it is opened again. What the page was showing goes with it, so
 * opening the card returns to the same tab rather than the default one.
 *
 * Browser storage is right for this: it is one person's view of their own
 * screen, it must survive navigating and reloading, and losing it only loses
 * a shortcut - the job itself is untouched.
 */

export type ProjectTab = "diff" | "code" | "checks" | "history" | "spec" | "trace" | "team";

export interface MinimizedJob {
  id: string;
  name: string;
  tab?: ProjectTab;
  minimizedAt: number;
}

const KEY = "pixe:minimized-jobs";
const listeners = new Set<() => void>();
let cache: MinimizedJob[] | null = null;
const EMPTY: MinimizedJob[] = [];

function read(): MinimizedJob[] {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    cache = Array.isArray(parsed)
      ? parsed.filter((j): j is MinimizedJob => Boolean(j) && typeof (j as MinimizedJob).id === "string").slice(0, 20)
      : [];
  } catch {
    cache = [];
  }
  return cache;
}

function write(next: MinimizedJob[]) {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or full storage: the dock still works for this page's life.
  }
  listeners.forEach((l) => l());
}

export function minimizeJob(job: Omit<MinimizedJob, "minimizedAt">) {
  write([{ ...job, minimizedAt: Date.now() }, ...read().filter((j) => j.id !== job.id)]);
}

/** Opening a card brings the job back, and returns what it was showing. */
export function restoreJob(id: string): MinimizedJob | null {
  const job = read().find((j) => j.id === id) ?? null;
  if (job) write(read().filter((j) => j.id !== id));
  return job;
}

export function dismissJob(id: string) {
  write(read().filter((j) => j.id !== id));
}

/** The tab to open a project on, once - set when its card is opened. */
export function takeRestoredTab(id: string): ProjectTab | null {
  try {
    const tab = sessionStorage.getItem(`pixe:restore-tab:${id}`);
    sessionStorage.removeItem(`pixe:restore-tab:${id}`);
    return (tab as ProjectTab | null) ?? null;
  } catch {
    return null;
  }
}

export function rememberTab(id: string, tab: ProjectTab | undefined) {
  if (!tab) return;
  try {
    sessionStorage.setItem(`pixe:restore-tab:${id}`, tab);
  } catch {
    // Opens on the default tab instead.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    cache = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useMinimizedJobs(): MinimizedJob[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}
