"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, ArrowUpRight, BadgeCheck, ClipboardCheck, Plus, RadioTower, Shield } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTRPC } from "@/trpc/client";
import { operatorKinds, operatorTypeName } from "../spec";
import { OperatorAvatar } from "./avatar";
import { Field, labeledDate, OperatorShell, panel, Problem, StatusBadge } from "./shared";

const activityText: Record<string, string> = {
  approval_requested: "Approval requested", budget_warning: "Monthly budget warning",
  escalated: "Work needs attention", stop: "Emergency stop", suspended: "Operator suspended",
  step_completed: "Report verified", platform_stop: "Platform stop enabled", approval_expired: "Approval expired",
  website_verified: "Website checks finished", website_repair_proposed: "Website repair proposed",
};

export function OperatorWorkspace() {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const [reason, setReason] = useState("");
  const list = useQuery(trpc.operator.list.queryOptions(undefined, { refetchInterval: 5000 }));
  const refresh = () => cache.invalidateQueries({ queryKey: trpc.operator.list.queryKey() });
  const mutationOptions = { onSuccess: refresh, onError: (error: { message: string }) => toast.error(error.message) };
  const stop = useMutation(trpc.operator.stopPlatform.mutationOptions(mutationOptions));
  const govern = useMutation(trpc.operator.decideLevel.mutationOptions(mutationOptions));
  const control = useMutation(trpc.operator.control.mutationOptions(mutationOptions));
  const data = list.data;
  const counts = data ? [
    { name: "Running Operators", value: data.operators.filter((item) => !item.platformStopped && (item.status === "active" || item.status === "shadow")).length, icon: RadioTower },
    { name: "Pending approvals", value: data.approvals.length, icon: ClipboardCheck },
    { name: "Verified reports", value: data.verifiedReports, icon: BadgeCheck },
  ] : [];

  return <OperatorShell root>
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-4xl font-semibold tracking-tight">Operators</h1>
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">Delegate ongoing work and review the evidence behind each outcome.</p>
      </div>
      <Button asChild><Link href="/operators/hire"><Plus aria-hidden /> Hire an Operator</Link></Button>
    </div>
    {list.isPending && <p role="status" className="text-sm text-muted-foreground">Loading Operators…</p>}
    {list.error && <Problem>{list.error.message}</Problem>}
    {data && <>
      <div className="mb-7 grid gap-3 sm:grid-cols-3">
        {counts.map(({ name, value, icon: Icon }) => <div className={panel} key={name}>
          <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground"><span>{name}</span><Icon className="size-4 text-primary" aria-hidden /></div>
          <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
        </div>)}
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className={panel}>
          <h2 className="mb-4 text-lg font-semibold">Your Operators</h2>
          {!data.operators.length && <div className="rounded-xl border border-dashed py-10 text-center">
            <RadioTower className="mx-auto size-7 text-primary" aria-hidden />
            <p className="mt-3 font-medium">Hire your first Operator</p>
            <p className="mx-auto mt-1 max-w-xs px-2 text-sm text-muted-foreground">Start with a project you own and set the goals you want to track.</p>
            <Button asChild variant="secondary" className="mt-4"><Link href="/operators/hire">Open hire wizard</Link></Button>
          </div>}
          <ul className="space-y-2">
            {data.operators.map((operator) => <li key={operator.id}>
              <Link href={`/operators/${operator.id}`} className="group block rounded-xl border px-4 py-3.5 transition-colors hover:border-primary/50 hover:bg-background">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex min-w-0 items-center gap-2 break-all font-medium group-hover:text-primary"><OperatorAvatar avatar={operator.avatar} className="shrink-0" />{operator.name}</h3><StatusBadge status={operator.platformStopped && ["active", "shadow"].includes(operator.status) ? "stopped" : operator.status} /></div>
                <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{operator.mission}</p>
                <p className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{operatorTypeName(operator.kind)} · Level {operator.autonomy}</span><ArrowUpRight className="size-4" aria-hidden />
                </p>
              </Link>
            </li>)}
          </ul>
        </section>
        <div className="space-y-5">
          <section className={panel} id="approvals">
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold"><ClipboardCheck className="size-4 text-primary" aria-hidden /> Approval inbox</h2>
            {!data.approvals.length && <p className="text-sm text-muted-foreground">No reports are waiting for your decision.</p>}
            <ul className="divide-y">
              {data.approvals.map((item) => <li key={item.id}>
                <Link href={`/operators/${item.operatorId}?tab=work&item=${item.id}`} className="block rounded-sm py-3 text-sm hover:text-primary">
                  <span className="font-medium">{item.title}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{item.operatorName} · Expires {item.approvalUntil ? labeledDate(item.approvalUntil) : "soon"}</span>
                </Link>
              </li>)}
            </ul>
          </section>
          <section className={panel}>
            <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold"><Activity className="size-4 text-primary" aria-hidden /> Notifications</h2>
            {!data.attention.length && <p className="text-sm text-muted-foreground">No Operator updates yet.</p>}
            <ul className="divide-y">
              {data.attention.map((event) => <li key={event.id}>
                <Link href={`/operators/${event.operatorId}?tab=activity`} className="block py-3 text-sm hover:text-primary">
                  {activityText[event.event] ?? event.event}
                  <span className="mt-1 block text-xs text-muted-foreground">{event.operator.name} · {labeledDate(event.createdAt)}</span>
                </Link>
              </li>)}
            </ul>
          </section>
        </div>
      </div>
      {data.reassignments.length > 0 && <section className={`mt-5 ${panel}`}>
        <h2 className="mb-3 text-lg font-semibold">Assigned succession</h2>
        {data.reassignments.map((item) => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
          <span>{item.name}</span>
          <Button size="sm" variant="outline" disabled={control.isPending} onClick={() => control.mutate({ id: item.id, action: "reassign" })}>Accept ownership</Button>
        </div>)}
      </section>}
      {data.admin && <section className={`mt-5 ${panel}`}>
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Shield className="size-4 text-primary" aria-hidden /> Governance</h2>
        <p className="mt-1 text-sm text-muted-foreground">Suspend processing across the platform or review elevated autonomy and emergency stops.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {(["all", ...operatorKinds] as const).map((kind) => {
            const stopped = data.controls.some((control) => control.id === kind && control.stopped);
            return <Button key={kind} variant={stopped ? "secondary" : "outline"} size="sm" disabled={stop.isPending}
              onClick={() => stop.mutate({ kind, stopped: !stopped })}>
              {stopped ? "Release" : "Stop"} {kind} Operators
            </Button>;
          })}
        </div>
        {data.governance.length > 0 && <div className="mt-5 border-t pt-4">
          <Field label="Review reason"><Input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></Field>
          <ul className="mt-3 divide-y">
            {data.governance.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div><p className="text-sm font-medium">{item.name}</p><p className="text-xs text-muted-foreground">{item.pendingLevel ? `Level ${item.pendingLevel} request` : item.status === "stopped" ? "Emergency stop" : "Incident review"}</p></div>
              <div className="flex flex-wrap gap-2">
                {item.pendingLevel ? <>
                  <Button size="sm" disabled={govern.isPending || !reason.trim() || item.ownerId === data.userId} onClick={() => govern.mutate({ id: item.id, approve: true, reason })}>Approve level</Button>
                  <Button size="sm" variant="outline" disabled={govern.isPending || !reason.trim() || item.ownerId === data.userId} onClick={() => govern.mutate({ id: item.id, approve: false, reason })}>Reject level</Button>
                  {item.ownerId === data.userId && <p className="self-center text-xs text-muted-foreground">A second administrator is required.</p>}
                </> : <Button size="sm" variant="outline" disabled={control.isPending || (item.status === "underReview" && !reason.trim())}
                  onClick={() => control.mutate({ id: item.id, action: item.status === "stopped" ? "beginReview" : "release", reason: reason.trim() || undefined })}>
                  {item.status === "stopped" ? "Open incident review" : "Release to draft"}
                </Button>}
              </div>
            </li>)}
          </ul>
        </div>}
        {data.capabilityRequests.length > 0 && <div className="mt-5 border-t pt-4">
          <h3 className="mb-2 text-sm font-medium">Capability requests</h3>
          <ul className="divide-y">
            {data.capabilityRequests.map((request) => <li className="py-2 text-sm" key={request.id}>
              {request.detail} <span className="text-xs text-muted-foreground">· {request.operator.name} · {labeledDate(request.createdAt)}</span>
            </li>)}
          </ul>
        </div>}
      </section>}
    </>}
  </OperatorShell>;
}
