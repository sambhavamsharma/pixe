"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertOctagon, ArrowLeft, ArrowUpRight, CheckCircle2, Clock3, Pause, Pencil, Play } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTRPC } from "@/trpc/client";
import { AUTONOMY, CAPABILITIES, METRICS, operatorTypeName, PROJECT_REVIEW_CAPABILITIES, type ProjectReviewCapability } from "../spec";
import { AvatarPicker, OperatorAvatar } from "./avatar";
import { OperatorMemory } from "./memory";
import { Field, labeledDate, money, OperatorShell, panel, Problem, selectClass, StatusBadge } from "./shared";
import type { OperatorDetail } from "./types";
import { WorkQueue } from "./work";

const tabs = { overview: "Overview", work: "Work queue", activity: "Activity", memory: "Memory", access: "Access", controls: "Controls" } as const;

function OutcomeOverview({ detail }: { detail: OperatorDetail }) {
  const resultNames = { identified: "Identified", approved: "Approved", realised: "Published", verified: "Verified" };
  const total = detail.spec.monthlyPaise;
  return <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
    <section className={panel}>
      <h2 className="text-lg font-semibold">Monthly goals</h2>
      <div className="mt-3 divide-y">
        {detail.goals.map((goal, index) => <div key={index} className="py-3">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-medium">{goal.statement}</h3><span className="shrink-0 text-sm tabular-nums">{goal.value ?? "—"} / {goal.target}</span>
          </div>
          <Progress className="my-2 h-1.5" aria-label={goal.statement} value={Math.min(100, (goal.value ?? 0) / goal.target * 100)} />
          <p className="text-xs text-muted-foreground">{METRICS[goal.metric]} · {goal.verification === "owner" ? "Owner-confirmed" : "System verified"}</p>
        </div>)}
      </div>
    </section>
    <div className="space-y-5">
      <section className={panel}>
        <h2 className="text-lg font-semibold">Report outcomes</h2>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-2 2xl:grid-cols-4">
          {Object.entries(detail.outcomes).map(([key, value]) => <div key={key} className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">{resultNames[key as keyof typeof resultNames]}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
          </div>)}
        </div>
      </section>
      <section className={panel}>
        <h2 className="text-lg font-semibold">Operating budget</h2>
        <p className="mt-2 text-sm">{money(detail.costPaise)} used of {money(total)} this month</p>
        <Progress aria-label="Monthly budget usage" className="mt-2 h-1.5" value={total ? Math.min(100, detail.costPaise / total * 100) : 0} />
        <p className="mt-3 text-xs text-muted-foreground">{detail.spec.dailyActions} actions/day · {detail.spec.planDepth} steps/plan</p>
      </section>
      <section className={panel}>
        <h2 className="text-lg font-semibold">Shadow agreement</h2>
        <p className="mt-2 text-sm text-muted-foreground">{detail.shadow.reviewed
          ? `${Math.round(100 * detail.shadow.agreed / detail.shadow.reviewed)}% agreement across ${detail.shadow.reviewed} reviewed recommendations.`
          : "Owner feedback will appear after the first Shadow recommendation is reviewed."}</p>
      </section>
    </div>
  </div>;
}

function AccessPanel({ detail }: { detail: OperatorDetail }) {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const editable = Boolean(detail.project) && ["active", "shadow", "paused"].includes(detail.status);
  const configure = useMutation(trpc.operator.configureReviews.mutationOptions({
    onSuccess: () => cache.invalidateQueries({ queryKey: trpc.operator.pathKey() }),
    onError: (error) => toast.error(error.message),
  }));
  const reviewCapabilities = detail.spec.capabilities.filter((capability): capability is ProjectReviewCapability => capability in PROJECT_REVIEW_CAPABILITIES);
  return <div className="grid gap-5 lg:grid-cols-2">
    <section className={panel}>
      <h2 className="text-lg font-semibold">Access and identity</h2>
      <dl className="mt-4 space-y-3 text-sm">
        <div><dt className="text-muted-foreground">Pixie registry</dt><dd className="break-all font-mono text-xs">operator:{detail.id}</dd></div>
        <div><dt className="text-muted-foreground">Operator type</dt><dd>{operatorTypeName(detail.spec.kind)}</dd></div>
        <div><dt className="text-muted-foreground">Project grant</dt><dd>{detail.project ?
          <Link className="inline-flex items-center gap-1 text-primary hover:underline" href={`/projects/${detail.project.id}`}>{detail.project.name} <ArrowUpRight className="size-3.5" aria-hidden /></Link>
          : "Project access lost"}</dd></div>
        <div><dt className="text-muted-foreground">Data scope</dt><dd>Job status, verification summaries, and approved internal memory.</dd></div>
        <div><dt className="text-muted-foreground">Publication policy</dt><dd className="capitalize">{detail.spec.publishPolicy}</dd></div>
      </dl>
    </section>
    <section className={panel}>
      <h2 className="text-lg font-semibold">Capabilities</h2>
      <ul className="my-4 space-y-2 text-sm">{detail.spec.capabilities.map((capability) => <li key={capability} className="flex items-center gap-2"><CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden />{CAPABILITIES[capability]}</li>)}</ul>
      {editable && <div className="space-y-4 border-t pt-4">
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={detail.spec.proactive} disabled={configure.isPending} onChange={(event) => configure.mutate({ id: detail.id, enabled: event.target.checked })} />
          <span><strong>Proactive work</strong><span className="mt-1 block text-muted-foreground">Queue reviews in response to new project evidence. Actions still follow the Operator’s scope, approvals, and budgets.</span></span></label>
        {detail.signal && <p className="text-sm text-muted-foreground">Latest project signal · {detail.signal}</p>}
        {detail.suggestions.length > 0 && <div className="space-y-3"><h3 className="text-sm font-semibold">Suggested for this project</h3>{detail.suggestions.map((capability) => <div key={capability} className="rounded-xl border bg-background/50 p-3">
          <p className="text-sm font-medium">{CAPABILITIES[capability]}</p><p className="mt-1 text-xs text-muted-foreground">{PROJECT_REVIEW_CAPABILITIES[capability].outcome}</p>
          <Button size="sm" variant="outline" className="mt-3" disabled={configure.isPending || detail.autonomy < 1 || (capability === "previewWatch" && detail.spec.planDepth < 2)} onClick={() => configure.mutate({ id: detail.id, capability, enabled: true })}>Enable this review</Button>
        </div>)}</div>}
        {reviewCapabilities.map((capability) => <label key={capability} className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-4 accent-primary" checked disabled={configure.isPending} onChange={() => configure.mutate({ id: detail.id, capability, enabled: false })} />{CAPABILITIES[capability]}</label>)}
      </div>}
    </section>
  </div>;
}

function IdentityEditor({ detail }: { detail: OperatorDetail }) {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(detail.spec.name);
  const [avatar, setAvatar] = useState(detail.spec.avatar ?? "comet");
  const save = useMutation(trpc.operator.updateIdentity.mutationOptions({
    onSuccess: async () => {
      setOpen(false);
      await cache.invalidateQueries({ queryKey: trpc.operator.pathKey() });
    },
    onError: (error) => toast.error(error.message),
  }));
  return <Dialog open={open} onOpenChange={(next) => {
    if (next) { setName(detail.spec.name); setAvatar(detail.spec.avatar ?? "comet"); }
    setOpen(next);
  }}>
    <DialogTrigger asChild><Button size="sm" variant="ghost"><Pencil aria-hidden /> Edit name and avatar</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Edit Operator identity</DialogTitle><DialogDescription>Your name and avatar appear in Operator activity on Pixie home.</DialogDescription></DialogHeader>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (name.trim().length >= 2) save.mutate({ id: detail.id, name, avatar });
      }}>
        <Field label="Operator name"><Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} /></Field>
        <AvatarPicker value={avatar} onChange={setAvatar} />
        <DialogFooter><Button type="submit" disabled={save.isPending || name.trim().length < 2}>Save identity</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function LiveDetail({ detail, initialTab, item }: { detail: OperatorDetail; initialTab?: string; item?: string }) {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const [tab, setTab] = useState(initialTab && Object.hasOwn(tabs, initialTab) ? initialTab : "overview");
  const [incident, setIncident] = useState(false);
  const [reason, setReason] = useState("");
  const [level, setLevel] = useState<number>();
  const updated = () => cache.invalidateQueries({ queryKey: trpc.operator.pathKey() });
  const control = useMutation(trpc.operator.control.mutationOptions({
    onSuccess: async (result) => {
      setIncident(false);
      setReason("");
      setLevel(undefined);
      if (result?.suspended) toast.info("The Operator was suspended during a scope or review check.");
      await updated();
    },
    onError: (error) => toast.error(error.message),
  }));
  const deploy = useMutation(trpc.operator.deploy.mutationOptions({ onSuccess: updated, onError: (error) => toast.error(error.message) }));
  const queue = useMutation(trpc.operator.queue.mutationOptions({
    onSuccess: async (result) => {
      await updated();
      if (result.suspended) toast.info("The Operator was suspended during a scope or review check.");
      else {
        toast.success("Evaluation queued");
        setTab("work");
      }
    },
    onError: (error) => toast.error(error.message),
  }));
  const { id, spec, status } = detail;
  const running = status === "active" || status === "shadow";
  const granted = Boolean(detail.project);
  const shadowReady = detail.shadowEndsAt && detail.shadowEndsAt <= new Date();
  const canStop = !["stopped", "underReview", "retired"].includes(status);
  return <>
    <Link href="/operators" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> All Operators</Link>
    <div className="mb-6 flex flex-wrap items-start justify-between gap-5 rounded-2xl border bg-card/75 p-5 sm:p-6">
      <div className="min-w-0 max-w-2xl">
        <div className="mb-2 flex flex-wrap items-center gap-2"><OperatorAvatar avatar={spec.avatar} active={running && !detail.stopped && detail.work.some(({ status }) => status === "working")} /><StatusBadge status={status} /><span className="text-xs text-muted-foreground">{operatorTypeName(spec.kind)} · Level {detail.autonomy}</span><IdentityEditor detail={detail} /></div>
        <h1 className="break-words text-3xl font-semibold tracking-tight sm:text-4xl">{spec.name}</h1>
        <p className="mt-2 break-words text-sm text-muted-foreground">{spec.mission}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {status === "draft" && <>
          <Button asChild variant="outline"><Link href={`/operators/hire?edit=${id}`}>Edit draft</Link></Button>
          <Button disabled={deploy.isPending || detail.stopped || !granted} onClick={() => deploy.mutate({ id })}>Deploy in Shadow</Button>
        </>}
        {running && <Button disabled={queue.isPending || detail.stopped || !granted} onClick={() => queue.mutate({ id })}><Play aria-hidden /> Evaluate now</Button>}
        {running && <Button variant="outline" disabled={control.isPending} onClick={() => control.mutate({ id, action: "pause" })}><Pause aria-hidden /> Pause</Button>}
        {status === "paused" && <Button variant="outline" disabled={control.isPending || detail.stopped || !granted} onClick={() => control.mutate({ id, action: "resume" })}><Play aria-hidden /> Resume</Button>}
        {canStop && <Button variant="outline" className="border-red-500/35 text-red-300" onClick={() => setIncident(true)}><AlertOctagon aria-hidden /> Emergency stop</Button>}
      </div>
    </div>
    {detail.stopped && <Problem>The platform stop is enabled for this Operator.</Problem>}
    {!granted && <Problem>Project access was revoked. Restore the project grant to view reports, work, and memory.</Problem>}
    {status === "shadow" && granted && <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm">
      <p className="flex items-start gap-2"><Clock3 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        {shadowReady ? "Shadow is complete. Review the recommendations before activation." : `Shadow ends ${detail.shadowEndsAt ? labeledDate(detail.shadowEndsAt, spec.timezone) : "after 14 days"}.`}
      </p>
      {shadowReady && <Button size="sm" disabled={control.isPending || detail.stopped} onClick={() => control.mutate({ id, action: "activate" })}>Activate</Button>}
    </div>}
    <Tabs value={tab} onValueChange={setTab} className="gap-5">
      <TabsList className="h-auto w-full justify-start overflow-x-auto sm:w-fit" aria-label="Operator sections">
        {Object.entries(tabs).map(([name, label]) => <TabsTrigger key={name} value={name} className="flex-none">{label}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="overview">{granted && <OutcomeOverview detail={detail} />}</TabsContent>
      <TabsContent value="work"><WorkQueue detail={detail} focused={item} /></TabsContent>
      <TabsContent value="memory">{granted && <OperatorMemory detail={detail} />}</TabsContent>
      <TabsContent value="access"><AccessPanel detail={detail} /></TabsContent>
      <TabsContent value="activity"><section className={panel}>
        <h2 className="text-lg font-semibold">Activity and audit trail</h2>
        {!detail.activity.length && <p className="mt-3 text-sm text-muted-foreground">Awaiting the first activity.</p>}
        <ul className="mt-3 divide-y">
          {detail.activity.map((event) => <li key={event.id} className="grid gap-1 py-3 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
            <time className="text-xs text-muted-foreground" dateTime={event.createdAt.toISOString()}>{labeledDate(event.createdAt, spec.timezone)}</time>
            <div className="min-w-0">
              <p className="font-medium capitalize">{event.event.replaceAll("_", " ")} {event.policy && <span className="ml-1 text-xs font-normal text-muted-foreground">· {event.policy}</span>}</p>
              {event.detail && <p className="mt-0.5 break-words text-muted-foreground">{event.detail}</p>}
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{event.actor} · {event.correlationId}</p>
            </div>
          </li>)}
        </ul>
      </section></TabsContent>
      <TabsContent value="controls"><section className={panel}>
        <h2 className="text-lg font-semibold">Operator controls</h2>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Recertification</h3>
            <p className="text-sm text-muted-foreground">Review by {labeledDate(spec.reviewAt, spec.timezone)}.</p>
            {spec.expiresAt && <p className="text-sm text-muted-foreground">Expires {labeledDate(spec.expiresAt, spec.timezone)}.</p>}
            {["shadow", "active", "paused", "suspended"].includes(status) &&
              <Button variant="outline" size="sm" disabled={control.isPending} onClick={() => control.mutate({ id, action: "recertify" })}>Recertify scope</Button>}
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Autonomy</h3>
            <p className="text-sm text-muted-foreground">Level {detail.autonomy} · {AUTONOMY[detail.autonomy]?.name}{detail.pendingLevel && ` · Level ${detail.pendingLevel} review pending`}</p>
            {["active", "shadow", "paused"].includes(status) && <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[150px] flex-1"><Field label="Requested level"><select className={selectClass} value={level ?? detail.autonomy} onChange={(event) => setLevel(Number(event.target.value))}>
                {AUTONOMY.map(({ name }, index) => <option key={name} value={index}>Level {index} · {name}</option>)}
              </select></Field></div>
              <Button size="sm" variant="outline" disabled={control.isPending || level === undefined || level === detail.autonomy} onClick={() => control.mutate({ id, action: "autonomy", level })}>Apply level</Button>
            </div>}
          </div>
        </div>
        {status !== "retired" && <div className="mt-5 border-t pt-4">
          <Button size="sm" variant="ghost" disabled={control.isPending} onClick={() => {
            if (window.confirm("Retire this Operator and close its remaining work?")) control.mutate({ id, action: "retire" });
          }}>Retire Operator</Button>
        </div>}
      </section></TabsContent>
    </Tabs>
    <Dialog open={incident} onOpenChange={setIncident}>
      <DialogContent>
        <DialogHeader><DialogTitle>Emergency stop</DialogTitle><DialogDescription>Close queued work, invalidate approvals, and freeze memory. An administrator must review the incident before redeployment.</DialogDescription></DialogHeader>
        <Field label="Incident reason"><Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></Field>
        <DialogFooter><Button variant="destructive" disabled={!reason.trim() || control.isPending} onClick={() => control.mutate({ id, action: "stop", reason })}>Stop Operator</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

export function OperatorView({ id, tab, item }: { id: string; tab?: string; item?: string }) {
  const trpc = useTRPC();
  const result = useQuery(trpc.operator.detail.queryOptions({ id, workId: item }, { refetchInterval: 3000 }));
  return <OperatorShell>
    {result.isPending && <p role="status" className="text-sm text-muted-foreground">Loading Operator…</p>}
    {result.error && <Problem>{result.error.message}</Problem>}
    {result.data && <LiveDetail key={`${id}:${tab}:${item}`} detail={result.data} initialTab={tab} item={item} />}
  </OperatorShell>;
}
