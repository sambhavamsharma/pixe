"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BotIcon, ChevronRightIcon, CogIcon, Loader2Icon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { MemberStatus } from "@/lib/team-status";
import type { TeamMember, TeamStage } from "@/lib/team-roster";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * The team behind a project: every agent and every check in code, in the
 * order they work, filled in from the run's trace - who is working now, what
 * each one cost, what each check decided, where the time went. Click a member
 * for its last reply and its recent tool calls.
 */

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const secs = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);

const STATE_STYLE: Record<string, { ring: string; label: string; dot: string }> = {
  working: { ring: "border-primary ring-2 ring-primary/30", label: "Working", dot: "bg-primary animate-pulse" },
  done: { ring: "border-emerald-500/60", label: "Done", dot: "bg-emerald-500" },
  passed: { ring: "border-emerald-500/60", label: "Passed", dot: "bg-emerald-500" },
  warning: { ring: "border-amber-500/70", label: "Passed with warnings", dot: "bg-amber-500" },
  failed: { ring: "border-destructive/70", label: "Failed", dot: "bg-destructive" },
  idle: { ring: "border-border opacity-70", label: "Did not run", dot: "bg-muted-foreground/40" },
};

const LANE_COLORS = ["#6366f1", "#14b8a6", "#f97316", "#ec4899", "#84cc16", "#0ea5e9", "#eab308", "#a855f7", "#ef4444", "#64748b"];

export function TeamPanel({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const [runId, setRunId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const team = useQuery(
    trpc.harness.team.queryOptions({ projectId, runId }, { refetchInterval: (q) => (q.state.data?.running ? 3000 : false) }),
  );
  const data = team.data;

  const colorOf = useMemo(() => {
    const ids = [...new Set((data?.timeline ?? []).map((s) => s.id))];
    return (id: string) => LANE_COLORS[ids.indexOf(id) % LANE_COLORS.length] ?? LANE_COLORS[0];
  }, [data?.timeline]);

  if (team.isLoading) {
    return (
      <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" /> Reading the team…
      </p>
    );
  }
  if (!data) return <p className="p-4 text-sm text-muted-foreground">Could not read this project&apos;s team.</p>;

  const memberById = new Map<string, TeamMember>();
  for (const st of [...(data.roster.lead ? [data.roster.lead] : []), ...data.roster.branches.flatMap((b) => b.stages)]) for (const m of st.members) memberById.set(m.id, m);
  const status = (id: string): MemberStatus | undefined => data.members[id];
  const pick = selected ? memberById.get(selected) : null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto">
      {/* Run, state and totals */}
      <div className="flex flex-wrap items-center gap-2 border-b p-2 text-sm">
        {data.runs.length > 0 && (
          <select
            aria-label="Run"
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={data.runId ?? ""}
            onChange={(e) => setRunId(e.target.value)}
          >
            {data.runs.map((r) => (
              <option key={r.runId} value={r.runId}>
                {new Date(r.modified).toLocaleString()}
              </option>
            ))}
          </select>
        )}
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
            data.running ? "border-primary text-primary" : "text-muted-foreground",
          )}
        >
          <span className={cn("size-1.5 rounded-full", data.running ? "bg-primary animate-pulse" : "bg-muted-foreground/50")} />
          {data.running ? `Working${data.active ? `: ${memberById.get(data.active)?.label ?? data.active}` : ""}` : (data.stopped ?? "No run yet")}
        </span>
        <span className="text-xs text-muted-foreground">
          {data.totals.calls} model calls · {data.totals.requests} requests · {k(data.totals.tokens)} tokens · {secs(data.totals.wallMs)}
        </span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => team.refetch()} aria-label="Refresh">
          <RefreshCwIcon className="size-3.5" />
        </Button>
      </div>

      <div className="flex flex-col gap-4 p-3">
        {/* The roster, in the order the team works */}
        {data.roster.lead && (
          <StageRow stages={[data.roster.lead]} status={status} selected={selected} onSelect={setSelected} models={data.models} label="Every message" />
        )}
        {data.roster.branches.map((b) => {
          const used = data.branchUsed === b.id;
          return (
            <div key={b.id} className={cn("flex flex-col gap-2", data.roster.branches.length > 1 && !used && "opacity-55")}>
              {data.roster.branches.length > 1 && (
                <p className="text-xs font-medium text-muted-foreground">
                  {b.label}
                  {used ? " - this run" : ""}
                </p>
              )}
              <StageRow stages={b.stages} status={status} selected={selected} onSelect={setSelected} models={data.models} />
            </div>
          );
        })}

        {/* Who worked when */}
        {data.timeline.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium text-muted-foreground">Handoffs over time</p>
            <Timeline segments={data.timeline} colorOf={colorOf} labelOf={(id) => memberById.get(id)?.label ?? id} onSelect={setSelected} />
          </div>
        )}

        {/* What stands out */}
        {data.insights.length > 0 && (
          <div className="rounded-lg border bg-muted/30 p-3">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <TriangleAlertIcon className="size-3.5" /> Worth knowing
            </p>
            <ul className="list-disc pl-5 text-xs leading-5">
              {data.insights.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </div>
        )}

        {/* One member in detail */}
        {pick && <MemberDetail member={pick} status={status(pick.id)} model={pick.modelRole ? data.models[pick.modelRole] : null} onClose={() => setSelected(null)} />}
      </div>
    </div>
  );
}

function StageRow(props: {
  stages: TeamStage[];
  status: (id: string) => MemberStatus | undefined;
  selected: string | null;
  onSelect: (id: string) => void;
  models: Record<string, string>;
  label?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      {props.label && <p className="text-xs font-medium text-muted-foreground">{props.label}</p>}
      <div className="flex flex-wrap items-stretch gap-1.5">
        {props.stages.map((st, i) => (
          <div key={i} className="flex items-stretch gap-1.5">
            {i > 0 && <ChevronRightIcon className="size-4 self-center text-muted-foreground" aria-hidden />}
            <div className="flex flex-col gap-1.5">
              {st.members.map((m) => (
                <MemberCard key={m.id} member={m} status={props.status(m.id)} selected={props.selected === m.id} onSelect={() => props.onSelect(m.id)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MemberCard({ member, status, selected, onSelect }: { member: TeamMember; status?: MemberStatus; selected: boolean; onSelect: () => void }) {
  const state = status?.state ?? "idle";
  const style = STATE_STYLE[state] ?? STATE_STYLE.idle;
  const Icon = member.kind === "agent" ? BotIcon : CogIcon;
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-44 flex-col gap-1 rounded-lg border bg-card p-2 text-left text-xs transition-colors hover:bg-muted/50",
        style.ring,
        selected && "bg-muted",
        member.kind === "code" && "border-dashed",
      )}
      title={member.job}
      aria-pressed={selected}
    >
      <span className="flex items-center gap-1.5 font-medium">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate">{member.label}</span>
        <span className={cn("ml-auto size-2 shrink-0 rounded-full", style.dot)} title={style.label} />
      </span>
      <span className="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{member.job}</span>
      {member.kind === "agent" && status && status.calls > 0 && (
        <span className="text-[11px] text-muted-foreground">
          {status.requests} req · {k(status.tokensIn + status.tokensOut)} tok · {secs(status.modelMs + status.toolMs)}
        </span>
      )}
      {member.kind === "code" && status?.last && <span className="line-clamp-2 text-[11px] text-muted-foreground">{status.last}</span>}
      {status && status.tools.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {status.tools.slice(0, 3).map((t) => (
            <span key={t.name} className={cn("rounded bg-muted px-1 py-px text-[10px]", t.errors && "text-destructive")}>
              {t.name}×{t.count}
            </span>
          ))}
        </span>
      )}
      {status && (status.reminders > 0 || status.historyTrims > 0 || status.errors.length > 0) && (
        <span className="text-[10px] text-amber-700 dark:text-amber-400">
          {[status.reminders && `${status.reminders} repeat`, status.historyTrims && `${status.historyTrims} trims`, status.errors.length && `${status.errors.length} errors`].filter(Boolean).join(" · ")}
        </span>
      )}
    </button>
  );
}

function Timeline({
  segments,
  colorOf,
  labelOf,
  onSelect,
}: {
  segments: { id: string; start: number; end: number; calls: number }[];
  colorOf: (id: string) => string;
  labelOf: (id: string) => string;
  onSelect: (id: string) => void;
}) {
  const start = segments[0].start;
  const span = Math.max(1, segments.at(-1)!.end - start);
  const ids = [...new Set(segments.map((s) => s.id))];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative h-6 w-full overflow-hidden rounded bg-muted">
        {segments.map((s, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onSelect(s.id)}
            className="absolute top-0 h-full border-r border-background/60"
            style={{ left: `${((s.start - start) / span) * 100}%`, width: `${Math.max(0.6, ((s.end - s.start) / span) * 100)}%`, background: colorOf(s.id) }}
            title={`${labelOf(s.id)}: ${s.calls} call${s.calls === 1 ? "" : "s"}, ${secs(s.end - s.start)}`}
            aria-label={`${labelOf(s.id)}, ${s.calls} calls`}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
        {ids.map((id) => (
          <span key={id} className="inline-flex items-center gap-1">
            <span className="size-2 rounded-sm" style={{ background: colorOf(id) }} /> {labelOf(id)}
          </span>
        ))}
        <span className="ml-auto">{secs(span)}</span>
      </div>
    </div>
  );
}

function MemberDetail({ member, status, model, onClose }: { member: TeamMember; status?: MemberStatus; model: string | null; onClose: () => void }) {
  const used = new Set((status?.tools ?? []).map((t) => t.name));
  return (
    <div className="rounded-lg border p-3 text-sm">
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0">
          <p className="font-medium">
            {member.label} <span className="text-xs font-normal text-muted-foreground">({member.kind === "agent" ? "agent" : "check in code"}, {member.id})</span>
          </p>
          <p className="text-xs text-muted-foreground">{member.job}</p>
          {member.modelRole && (
            <p className="text-xs text-muted-foreground">
              Model: {member.modelRole}
              {model ? ` - ${model}` : ""}
            </p>
          )}
        </div>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>
          Close
        </Button>
      </div>
      {member.tools && member.tools.length > 0 && (
        <p className="mb-2 flex flex-wrap gap-1 text-[11px]">
          {member.tools.map((t) => (
            <span key={t} className={cn("rounded border px-1.5 py-px", used.has(t) ? "border-primary/50" : "text-muted-foreground")}>
              {t}
            </span>
          ))}
        </p>
      )}
      {status?.last ? (
        <div className="mb-2">
          <p className="text-xs font-medium text-muted-foreground">{member.kind === "agent" ? "Last reply" : "Last verdict"}</p>
          <p className="line-clamp-[12] whitespace-pre-wrap rounded bg-muted/40 p-2 text-xs">{status.last}</p>
        </div>
      ) : (
        <p className="mb-2 text-xs text-muted-foreground">Nothing recorded for this run.</p>
      )}
      {status && status.recentTools.length > 0 && (
        <div className="mb-2">
          <p className="text-xs font-medium text-muted-foreground">Recent tool calls</p>
          <ul className="font-mono text-[11px] leading-5">
            {status.recentTools.map((t, i) => (
              <li key={i} className={cn(!t.ok && "text-destructive")}>
                {t.tool}({t.args.length > 70 ? t.args.slice(0, 70) + "…" : t.args}) → {k(t.resultChars)} chars
              </li>
            ))}
          </ul>
        </div>
      )}
      {status && status.gateNotes.length > 0 && (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Decisions</p>
          <ul className="text-xs leading-5">
            {status.gateNotes.map((g, i) => (
              <li key={i}>
                {g.label}
                {g.detail ? ` - ${g.detail}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
