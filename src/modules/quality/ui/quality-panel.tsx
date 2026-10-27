"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  GitCompareIcon,
  Loader2Icon,
  MinusCircleIcon,
  PackageCheckIcon,
  ShieldCheckIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import type { CheckResult, VerificationOutcome } from "@/lib/verification/types";
import { useTRPC } from "@/trpc/client";

/**
 * The project's verification, as the server recorded it.
 *
 * Every number and status here comes from a persisted QualityRun - nothing is
 * shown as passed before the server finished checking it. While a check or a
 * repair is running the panel polls and shows the stage it is on.
 */

interface Props {
  projectId: string;
  /** Open the version history comparing two checkpoints (or one with the live files). */
  onShowDiff: (checkpointId: string, against: string) => void;
  /** Verify/repair/export buttons - website projects only; a repository is verified by its runs. */
  actions?: boolean;
}

export const OUTCOME_STYLE: Record<VerificationOutcome | "unverified", { label: string; className: string }> = {
  verified: { label: "Verified", className: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400" },
  verified_with_warnings: { label: "Verified with warnings", className: "border-amber-500/40 text-amber-700 dark:text-amber-400" },
  incomplete: { label: "Not fully verified", className: "border-amber-500/40 text-amber-700 dark:text-amber-400" },
  failed: { label: "Checks failed", className: "border-destructive/40 text-destructive" },
  unverified: { label: "Not verified", className: "border-muted-foreground/30 text-muted-foreground" },
};

const CATEGORY_LABEL: Record<string, string> = {
  static: "Code",
  build: "Build",
  runtime: "Server",
  route: "Pages",
  browser: "In the browser",
  functional: "Behaviour",
  accessibility: "Accessibility (automated)",
  visual: "Visual",
  spec: "Specification",
};

const ATTEMPT_OUTCOME: Record<string, { label: string; className: string }> = {
  applied: { label: "Kept", className: "text-emerald-700 dark:text-emerald-400" },
  reverted: { label: "Reverted", className: "text-amber-700 dark:text-amber-400" },
  conflict: { label: "Not rolled back - conflict", className: "text-destructive" },
  "no-change": { label: "Changed nothing", className: "text-muted-foreground" },
  error: { label: "Could not run", className: "text-destructive" },
  running: { label: "Running", className: "text-muted-foreground" },
};

function StatusIcon({ check }: { check: CheckResult }) {
  if (check.status === "passed") return <CheckCircle2Icon className="size-4 flex-none text-emerald-600 dark:text-emerald-400" aria-label="Passed" />;
  if (check.status === "skipped") return <MinusCircleIcon className="size-4 flex-none text-muted-foreground" aria-label="Skipped" />;
  if (check.status === "error") return <AlertTriangleIcon className="size-4 flex-none text-amber-600 dark:text-amber-400" aria-label="Could not run" />;
  return (
    <XCircleIcon
      className={cn("size-4 flex-none", check.severity === "blocking" ? "text-destructive" : "text-amber-600 dark:text-amber-400")}
      aria-label="Failed"
    />
  );
}

function CheckRow({ check }: { check: CheckResult }) {
  const evidence = (check.evidence ?? []).filter((e) => e.kind !== "screenshot");
  const shots = (check.evidence ?? []).filter((e) => e.kind === "screenshot");
  return (
    <li className="border-b px-3 py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        <StatusIcon check={check} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-medium">{check.name}</span>
            {check.status !== "passed" && check.severity !== "info" && (
              <Badge variant="outline" className="h-5 px-1.5 text-[10px] uppercase">
                {check.status === "error" ? "could not run" : check.status === "skipped" ? "skipped" : check.severity}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{check.message}</p>
          {shots.map((s) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={s.text} src={`/api/quality/${s.text}`} alt="Screenshot of the page as verified" className="mt-2 max-h-48 rounded border" />
          ))}
          {evidence.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Evidence</summary>
              <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 text-[11px] leading-relaxed whitespace-pre-wrap">
                {evidence.map((e) => e.text).join("\n\n")}
              </pre>
            </details>
          )}
        </div>
        {check.durationMs > 1000 && <span className="flex-none text-[11px] text-muted-foreground">{(check.durationMs / 1000).toFixed(1)}s</span>}
      </div>
    </li>
  );
}

function CheckList({ checks }: { checks: CheckResult[] }) {
  // Problems first, then what passed, so the useful part is at the top.
  const order = (c: CheckResult) =>
    (c.status === "failed" ? 0 : c.status === "error" ? 1 : c.status === "skipped" ? 3 : 2) + (c.severity === "blocking" ? 0 : c.severity === "warning" ? 0.1 : 0.2);
  const groups = new Map<string, CheckResult[]>();
  for (const c of checks) groups.set(c.category, [...(groups.get(c.category) ?? []), c]);
  return (
    <div className="space-y-4">
      {[...groups.entries()].map(([category, items]) => (
        <section key={category} aria-label={CATEGORY_LABEL[category] ?? category}>
          <h3 className="mb-1 px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {CATEGORY_LABEL[category] ?? category}
          </h3>
          <ul className="rounded-lg border">
            {[...items].sort((a, b) => order(a) - order(b)).map((c) => (
              <CheckRow key={c.id} check={c} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const when = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString() : "");

export function QualityPanel({ projectId, onShowDiff, actions = true }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    ...trpc.quality.latest.queryOptions({ projectId }),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d?.active || d?.run?.status === "running" || d?.exportCheck?.status === "running" ? 2000 : 15000;
    },
  });

  const start = useMutation(
    trpc.quality.start.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.quality.latest.queryOptions({ projectId })),
      onError: (error) => toast.error(error.message),
    }),
  );

  if (isLoading) {
    return (
      <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" /> Loading verification…
      </p>
    );
  }

  const run = data?.run ?? null;
  const report = data?.report ?? null;
  const running = Boolean(data?.active || run?.status === "running" || data?.exportCheck?.status === "running");
  const outcome = (run?.status === "completed" ? run.outcome : null) as VerificationOutcome | null;
  const style = OUTCOME_STYLE[outcome ?? "unverified"];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b p-2">
        <Badge variant="outline" className={cn("gap-1", style.className)}>
          <ShieldCheckIcon className="size-3.5" />
          {run?.status === "running" ? "Verifying…" : run?.status === "error" ? "Verification could not run" : style.label}
        </Badge>
        {run?.status === "completed" && (
          <span className="text-xs text-muted-foreground">
            {run.counts.passed} passed · {run.counts.failed} failed · {run.counts.errored} could not run · {run.counts.skipped} skipped
            {data?.gate.stale ? " · changed since" : ""}
          </span>
        )}
        <div className={cn("ml-auto flex items-center gap-1.5", !actions && "hidden")}>
          <Hint text="Run every check again" side="bottom">
            <Button size="sm" variant="outline" disabled={running || start.isPending} onClick={() => start.mutate({ projectId, kind: "verify" })}>
              <ShieldCheckIcon /> Verify
            </Button>
          </Hint>
          <Hint text="Verify, then fix what can be fixed - each fix is kept only if it makes things better" side="bottom">
            <Button size="sm" variant="outline" disabled={running || start.isPending} onClick={() => start.mutate({ projectId, kind: "repair" })}>
              <WrenchIcon /> Repair
            </Button>
          </Hint>
          <Hint text="Install, build, start and test the download on its own, without Pixe" side="bottom">
            <Button size="sm" variant="outline" disabled={running || start.isPending} onClick={() => start.mutate({ projectId, kind: "export-check" })}>
              <PackageCheckIcon /> Check export
            </Button>
          </Hint>
        </div>
      </div>

      {running && (
        <p className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs" role="status">
          <Loader2Icon className="size-3.5 animate-spin" />
          {run?.status === "running" ? run.stage ?? "Working" : data?.exportCheck?.status === "running" ? data.exportCheck.stage ?? "Checking the export" : "Working"}
        </p>
      )}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
        {!run && (
          <p className="text-sm text-muted-foreground">
            Nothing has been verified yet. Every build is verified when it finishes; you can also run it now.
          </p>
        )}
        {run?.status === "error" && (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {run.error ?? "Verification could not run."}
          </p>
        )}

        {data && data.gate.requires !== "none" && (run?.status === "completed" || !run) && (
          <p className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
            {data.gate.requires === "warnings"
              ? "Download and deploy will ask you to accept the warnings below."
              : data.gate.stale
                ? "The project changed after this verification. Download and deploy will ask you to confirm until it is verified again."
                : "Download and deploy will ask you to confirm, because this build is not fully verified."}
          </p>
        )}

        {data && data.attempts.length > 0 && (
          <section aria-label="Repair attempts">
            <h3 className="mb-1 px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Repair attempts</h3>
            <ol className="space-y-2">
              {data.attempts.map((a) => {
                const o = ATTEMPT_OUTCOME[a.outcome] ?? ATTEMPT_OUTCOME.running;
                return (
                  <li key={a.id} className="rounded-lg border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">Attempt {a.attempt}</span>
                      <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                        {a.strategy === "agent" ? "repair agent" : "known fix"}
                      </Badge>
                      <span className={cn("text-xs font-medium", o.className)}>{o.label}</span>
                      <span className="text-xs text-muted-foreground">
                        blocking issues {a.beforeBlocking}
                        {a.afterBlocking !== null && a.afterBlocking !== undefined ? ` → ${a.afterBlocking}` : ""}
                      </span>
                      {a.checkpointBeforeId && a.filesChanged.length > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto h-7"
                          onClick={() => onShowDiff(a.checkpointBeforeId!, a.checkpointAfterId ?? "current")}
                        >
                          <GitCompareIcon /> Diff
                        </Button>
                      )}
                    </div>
                    <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                      {a.targets.slice(0, 5).map((t) => (
                        <li key={t.key}>
                          {t.message}
                          {t.file ? ` (${t.file})` : t.route ? ` (${t.route})` : ""}
                        </li>
                      ))}
                    </ul>
                    {a.filesChanged.length > 0 && (
                      <p className="mt-1 text-xs text-muted-foreground">Changed: {a.filesChanged.join(", ")}</p>
                    )}
                    {a.rollbackReason && <p className="mt-1 text-xs">Why: {a.rollbackReason}</p>}
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        {report && <CheckList checks={report.checks} />}
        {run?.completedAt && (
          <p className="text-[11px] text-muted-foreground">
            Verified {when(run.completedAt)} ({run.trigger}). Automated checks find a real subset of problems; they are not a
            certification of accessibility or security.
          </p>
        )}

        {data?.exportCheck && (
          <section aria-label="Export check" className="space-y-2">
            <h3 className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Export check - the download installed, built and tested on its own
            </h3>
            <p className="px-1 text-xs text-muted-foreground">
              {data.exportCheck.status === "running"
                ? "Running…"
                : data.exportCheck.status === "error"
                  ? `Could not run: ${data.exportCheck.error ?? "unknown error"}`
                  : `${OUTCOME_STYLE[(data.exportCheck.outcome ?? "unverified") as VerificationOutcome].label} · ${when(data.exportCheck.completedAt)}`}
            </p>
            {data.exportCheck.report && <CheckList checks={data.exportCheck.report.checks} />}
          </section>
        )}
      </div>
    </div>
  );
}
