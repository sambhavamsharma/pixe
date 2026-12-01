"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2Icon, RefreshCwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * What a run actually did, call by call: which agent asked, how big its
 * prompt had grown, what the model called, how long each tool took, where a
 * result was cut or a repeat flagged. Read from the run's trace
 * (src/lib/call-trace.ts) - the thing that answers "why did it die at turn 9".
 */

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);

export function TracePanel({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const [runId, setRunId] = useState<string | null>(null);
  const runs = useQuery(trpc.harness.traces.queryOptions({ projectId }, { refetchInterval: 5000 }));
  const trace = useQuery(trpc.harness.trace.queryOptions({ projectId, runId }, { refetchInterval: runId ? false : 3000 }));

  if (trace.isLoading) {
    return (
      <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" /> Reading the trace…
      </p>
    );
  }
  if (!trace.data) {
    return <p className="p-4 text-sm text-muted-foreground">No run has been traced for this project yet. The next one will be.</p>;
  }
  const { summary: s, entries } = trace.data;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b p-2 text-sm">
        <select
          aria-label="Run"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={trace.data.runId}
          onChange={(e) => setRunId(e.target.value)}
        >
          {(runs.data ?? []).map((r) => (
            <option key={r.runId} value={r.runId}>
              {new Date(r.modified).toLocaleString()} · {k(r.bytes)}B
            </option>
          ))}
        </select>
        <Button size="sm" variant="ghost" onClick={() => trace.refetch()} aria-label="Refresh">
          <RefreshCwIcon className="size-3.5" />
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-b p-3 text-xs sm:grid-cols-4">
        <Stat label="Model calls" value={`${s.modelCalls}${s.liveRequests !== s.modelCalls ? ` (${s.liveRequests} requests)` : ""}`} />
        <Stat label="Tokens in / out" value={`${k(s.tokensIn + s.estTokensIn)}${s.estTokensIn ? "~" : ""} / ${k(s.tokensOut)}`} />
        <Stat label="Largest prompt" value={`${k(s.maxPromptTokens)} tokens`} />
        <Stat label="Model time" value={secs(s.modelMs)} />
        <Stat label="Tool calls" value={`${s.toolCalls}${s.toolErrors ? ` · ${s.toolErrors} failed` : ""}`} />
        <Stat label="Results cut" value={String(s.pruned)} />
        <Stat label="Repeat reminders" value={String(s.reminders)} />
        <Stat label="Calls repaired / dropped" value={`${s.repairedCalls} / ${s.droppedCalls.length}`} />
      </dl>

      <ol className="min-h-0 flex-1 overflow-auto p-2 font-mono text-[11px] leading-5">
        {entries.map((e) => (
          <li
            key={e.seq}
            className={cn(
              "flex gap-2 rounded px-1",
              e.kind === "model" && "text-foreground",
              e.kind === "tool" && "pl-4 text-muted-foreground",
              e.kind === "note" && "pl-4 italic text-amber-700 dark:text-amber-400",
              ((e.kind === "model" && !e.ok) || (e.kind === "tool" && !e.ok)) && "text-destructive",
            )}
          >
            <span className="w-8 flex-none text-right text-muted-foreground">{e.seq}</span>
            {e.kind === "model" ? (
              <span>
                <b>{e.agent ?? "?"}</b> → {e.model ?? "model"} · {k(e.usage?.prompt ?? e.estTokens)} in
                {e.usage?.completion != null ? ` / ${k(e.usage.completion)} out` : ""} · {secs(e.latencyMs)}
                {e.attempts > 1 ? ` · ${e.attempts} attempts` : ""}
                {e.replayed ? " · replayed" : ""}
                {e.toolCalls.length ? ` · calls ${e.toolCalls.join(", ")}` : e.finishReason ? ` · ${e.finishReason}` : ""}
                {e.dropped.length ? ` · dropped ${e.dropped.map((d) => d.tool).join(", ")}` : ""}
                {e.error ? ` · ${e.error}` : ""}
              </span>
            ) : e.kind === "tool" ? (
              <span>
                {e.tool}({e.args.length > 90 ? e.args.slice(0, 90) + "…" : e.args}) · {k(e.resultChars)} chars · {secs(e.latencyMs)}
                {e.pruned ? " · cut" : ""}
                {e.repeat > 1 ? ` · repeat ×${e.repeat}` : ""}
                {e.reminder ? " · reminded" : ""}
                {e.error ? ` · ${e.error}` : ""}
              </span>
            ) : (
              <span>
                {e.label}
                {e.detail ? ` - ${e.detail}` : ""}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
