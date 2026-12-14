"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon, Loader2Icon, RefreshCcwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Is Pixe healthy right now: the model provider, the worker that runs builds,
 * what is queued and running, which previews are up, and how much disk the
 * runtime folders take. Refreshes itself every few seconds.
 */

const bytes = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`;

const ago = (iso: string | Date | null) => {
  if (!iso) return "-";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

const PROVIDER_NAME: Record<string, string> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  foundry: "Foundry Local",
  ollama: "Ollama",
  custom: "Custom endpoint",
};

const JOB_LABEL: Record<string, string> = {
  "project-task": "Build",
  "operator-website": "Operator website build",
  quality: "Checks",
  "verify-after-edit": "Re-check",
  "edit-text": "Text edit",
  "edit-image": "Image edit",
  undo: "Undo",
  restore: "Restore",
  "restore-preview": "Preview",
};

function Dot({ tone }: { tone: "good" | "warn" | "bad" | "idle" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 flex-none rounded-full",
        tone === "good" && "bg-emerald-500",
        tone === "warn" && "bg-amber-500",
        tone === "bad" && "bg-red-500",
        tone === "idle" && "bg-muted-foreground/40",
      )}
    />
  );
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="rounded-xl border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Unavailable({ error }: { error: string }) {
  return <p className="text-xs text-muted-foreground">Could not check: {error}</p>;
}

export default function StatusPage() {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data, isLoading, isFetching } = useQuery({
    ...trpc.status.overview.queryOptions({ forceKeyCheck: false }),
    refetchInterval: 4000,
  });

  const recheckKey = () =>
    queryClient.fetchQuery(trpc.status.overview.queryOptions({ forceKeyCheck: true })).then(() =>
      queryClient.invalidateQueries(trpc.status.overview.queryOptions({ forceKeyCheck: false })),
    );

  const liveWorker = data?.workers.ok ? data.workers.value.find((w) => w.alive) : undefined;

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-4">
          <button
            type="button"
            onClick={() => router.back()}
            aria-label="Back"
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ArrowLeftIcon className="size-4" />
          </button>
          <Link href="/" className="flex items-center gap-2">
            <Image src="/logo.png" alt="" width={20} height={20} />
          </Link>
          <h1 className="text-base font-semibold">Status</h1>
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {isFetching ? <Loader2Icon className="size-3 animate-spin" /> : null}
            {data ? `updated ${ago(data.checkedAt)}` : ""}
          </span>
        </div>
      </header>

      <main className="mx-auto grid max-w-3xl gap-4 px-4 py-8">
        {isLoading || !data ? (
          <p className="text-sm text-muted-foreground">Checking…</p>
        ) : (
          <>
            <Section
              title="Model provider"
              aside={
                <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => void recheckKey()}>
                  <RefreshCcwIcon className="size-3" /> Check again
                </Button>
              }
            >
              {data.provider.ok ? (
                <div className="space-y-1 text-sm">
                  <p className="flex items-center gap-2">
                    <Dot tone={data.provider.value.status === "ok" ? "good" : data.provider.value.status === "unknown" ? "warn" : "bad"} />
                    <span className="font-medium">{PROVIDER_NAME[data.provider.value.provider] ?? data.provider.value.provider}</span>
                    <span className="text-muted-foreground">- {data.provider.value.message}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Models: {[...new Set(data.provider.models)].join(" · ")} · checked {ago(data.provider.value.checkedAt)}
                    {data.provider.value.status !== "ok" && (
                      <>
                        {" · "}
                        <Link href="/settings" className="underline underline-offset-2">
                          fix in Settings
                        </Link>
                      </>
                    )}
                  </p>
                </div>
              ) : (
                <Unavailable error={data.provider.error} />
              )}
            </Section>

            <Section title="Worker">
              <div className="space-y-1 text-sm">
                <p className="flex items-center gap-2">
                  <Dot tone={liveWorker ? "good" : "bad"} />
                  {liveWorker ? (
                    <span>
                      Running ({liveWorker.mode === "external" ? "its own process" : "inside the web server"}, pid {liveWorker.pid}) - started{" "}
                      {ago(liveWorker.startedAt)}, last heartbeat {ago(liveWorker.heartbeatAt)}, {liveWorker.jobs} job(s) in hand
                    </span>
                  ) : (
                    <span>
                      Not running - builds wait in the queue. Start Pixe with <code className="text-xs">start-pixe.bat</code> or{" "}
                      <code className="text-xs">npm run worker</code>.
                    </span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  Web server: {data.runtime.production ? "production build" : "development mode"} · sign-in:{" "}
                  {data.runtime.auth === "local" ? "local (this computer only)" : "Clerk"} · worker setting: {data.runtime.workerMode} · up{" "}
                  {Math.round(data.runtime.uptimeSeconds / 60)} min · {bytes(data.runtime.rssBytes)} memory · Node {data.runtime.node}
                </p>
              </div>
            </Section>

            <Section title="Jobs">
              {data.jobs.ok ? (
                <div className="space-y-3 text-sm">
                  {data.jobs.value.active.length ? (
                    <ul className="divide-y rounded-lg border">
                      {data.jobs.value.active.map((j) => (
                        <li key={j.id} className="flex items-center gap-2 px-3 py-2">
                          <Dot tone={j.status === "queued" ? "idle" : j.status === "background" ? "warn" : "good"} />
                          <span className="font-medium">{JOB_LABEL[j.kind] ?? j.kind}</span>
                          <Link href={`/projects/${j.projectId}`} className="min-w-0 flex-1 truncate text-muted-foreground hover:text-foreground">
                            {j.projectName ?? j.projectId}
                          </Link>
                          <span className="text-xs text-muted-foreground">
                            {j.status === "queued" ? `queued ${ago(j.createdAt)}` : j.status === "background" ? "checks running" : `running ${ago(j.startedAt)}`}
                            {j.attempts > 1 ? ` · attempt ${j.attempts}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">Nothing running.</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Last 24 hours:{" "}
                    {Object.entries(data.jobs.value.last24h)
                      .map(([status, n]) => `${n} ${status}`)
                      .join(" · ") || "none"}
                  </p>
                  {data.jobs.value.recentFailed.length > 0 && (
                    <div>
                      <p className="mb-1 text-xs font-medium">Recent failures</p>
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {data.jobs.value.recentFailed.map((j) => (
                          <li key={j.id} className="truncate">
                            <Dot tone="bad" /> {JOB_LABEL[j.kind] ?? j.kind} · {j.projectName ?? j.projectId} · {ago(j.finishedAt)} - {j.error ?? "failed"}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <Unavailable error={data.jobs.error} />
              )}
            </Section>

            <Section title="Previews">
              {data.previews.ok ? (
                (() => {
                  const up = data.previews.value.filter((p) => p.up);
                  return (
                    <div className="space-y-2 text-sm">
                      <p className="text-xs text-muted-foreground">
                        {up.length} of {data.previews.value.length} preview servers running.
                      </p>
                      {up.length > 0 && (
                        <ul className="divide-y rounded-lg border">
                          {up.map((p) => (
                            <li key={p.projectId} className="flex items-center gap-2 px-3 py-2">
                              <Dot tone="good" />
                              <Link href={`/projects/${p.projectId}`} className="min-w-0 flex-1 truncate hover:underline">
                                {p.name ?? p.projectId}
                              </Link>
                              <a href={`http://localhost:${p.port}`} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:text-foreground">
                                localhost:{p.port}
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })()
              ) : (
                <Unavailable error={data.previews.error} />
              )}
            </Section>

            <Section title="Disk">
              {data.disk.ok ? (
                <ul className="space-y-1 text-sm">
                  {data.disk.value.map((d) => (
                    <li key={d.label} className="flex items-center justify-between gap-2">
                      <span>
                        {d.label} <span className="text-xs text-muted-foreground">({d.path})</span>
                      </span>
                      <span className="tabular-nums text-muted-foreground">{bytes(d.bytes)}</span>
                    </li>
                  ))}
                  <li className="flex items-center justify-between gap-2 border-t pt-1 font-medium">
                    <span>Total</span>
                    <span className="tabular-nums">{bytes(data.disk.value.reduce((n, d) => n + d.bytes, 0))}</span>
                  </li>
                </ul>
              ) : (
                <Unavailable error={data.disk.error} />
              )}
            </Section>
          </>
        )}
      </main>
    </div>
  );
}
