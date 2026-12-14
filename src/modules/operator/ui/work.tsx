"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ListChecks, Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTRPC } from "@/trpc/client";
import { WEBSITE_STEP_LABELS } from "../spec";
import { Field, labeledDate, money, panel, StatusBadge } from "./shared";
import type { OperatorDetail, WorkItem } from "./types";

const stepNames = { inspect: "Inspect evidence", draft: "Draft report", publish: "Publish internally", verify: "Verify publication", reviewProject: "Review project evidence", ...WEBSITE_STEP_LABELS } as const;
const open = ["queued", "working", "awaiting"];
const closed = ["escalated", "expired", "rejected", "cancelled"];

type DialogAction = "dismiss" | "reject" | "requestChanges" | "prioritize" | "retract";
const dialogTitles: Record<DialogAction, string> = { dismiss: "Dismiss work item", reject: "Reject publication", requestChanges: "Request changes", prioritize: "Change priority", retract: "Retract report" };

export function WorkQueue({ detail, focused }: { detail: OperatorDetail; focused?: string }) {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const [task, setTask] = useState("");
  const [website, setWebsite] = useState(false);
  const [websiteBrief, setWebsiteBrief] = useState("");
  const [filter, setFilter] = useState<"all" | "open" | "awaiting">("all");
  const [dialog, setDialog] = useState<{ action: DialogAction; item: WorkItem }>();
  const [reason, setReason] = useState("");
  const [priority, setPriority] = useState(60);
  const change = useMutation(trpc.operator.changeWork.mutationOptions({
    onSuccess: async () => {
      setDialog(undefined);
      await cache.invalidateQueries({ queryKey: trpc.operator.pathKey() });
    },
    onError: (error) => toast.error(error.message),
  }));
  const queue = useMutation(trpc.operator.queue.mutationOptions({
    onSuccess: async (result) => {
      setTask("");
      setWebsiteBrief("");
      await cache.invalidateQueries({ queryKey: trpc.operator.pathKey() });
      if (result.suspended) toast.info("The Operator was suspended during a scope or review check.");
      else toast.success("Work queued");
    },
    onError: (error) => toast.error(error.message),
  }));
  const usable = Boolean(detail.project) && ["shadow", "active", "paused"].includes(detail.status);
  const websiteEnabled = detail.project?.mode === "website" && detail.spec.capabilities.includes("buildWebsite");
  const review = detail.project?.mode === "chat" && detail.spec.capabilities.includes("researchReview") ? "researchReview" :
    detail.project?.mode === "repo" && detail.spec.capabilities.includes("gitReview") ? "gitReview" : undefined;
  const items = detail.work.filter((item) => filter === "all" || (filter === "open" ? open.includes(item.status) : item.status === "awaiting"));
  const sorted = [...items].sort((a, b) => {
    if (a.id === focused || b.id === focused) return a.id === focused ? -1 : 1;
    const openFirst = Number(open.includes(b.status)) - Number(open.includes(a.status));
    return openFirst || (open.includes(a.status) ? b.priority - a.priority : 0) || b.createdAt.getTime() - a.createdAt.getTime();
  });
  const act = (item: WorkItem, action: "approve" | "agree" | "disagree" | "retry") =>
    change.mutate({ id: detail.id, workId: item.id, action });
  const showDialog = (item: WorkItem, action: DialogAction) => {
    setReason("");
    setPriority(item.priority);
    setDialog({ item, action });
  };

  return <section className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><ListChecks className="size-4 text-primary" aria-hidden /> Work queue</h2>
      <div className="flex flex-wrap gap-1">
        {(["all", "open", "awaiting"] as const).map((value) => <Button key={value} size="sm" variant={filter === value ? "secondary" : "ghost"} aria-pressed={filter === value} onClick={() => setFilter(value)}>
          {value === "all" ? "All work" : value === "open" ? "Open" : "Awaiting approval"}
        </Button>)}
      </div>
    </div>
    {usable && <form className="my-4 flex flex-wrap items-end gap-2 rounded-xl border bg-background/60 p-3" onSubmit={(event) => {
      event.preventDefault();
      if (task.trim()) queue.mutate({ id: detail.id, title: task.trim(), websiteBrief: website ? websiteBrief.trim() : undefined });
    }}>
      {websiteEnabled && <label className="flex w-full items-center gap-2 text-sm">
        <input type="checkbox" checked={website} onChange={(event) => setWebsite(event.target.checked)} className="accent-primary" />
        Build or revise the website preview
      </label>}
      <div className="min-w-[180px] flex-1"><Field label="Assign work" description={website ? undefined : "Ask for release readiness, failure triage, or goal progress."}>
        <Input value={task} onChange={(event) => setTask(event.target.value)} maxLength={160} placeholder={website ? "Build the class booking website" : "Assess release readiness"} />
      </Field></div>
      {website && <div className="w-full"><Field label="Website brief" description="Describe the change and how the finished preview should behave.">
        <Textarea value={websiteBrief} onChange={(event) => setWebsiteBrief(event.target.value)} maxLength={2400} />
      </Field></div>}
      <Button type="submit" variant="secondary" disabled={queue.isPending || !task.trim() || (website && websiteBrief.trim().length < 10)}><Plus aria-hidden /> Assign</Button>
      {detail.project?.mode === "website" && !website && <Button type="button" variant="outline" disabled={queue.isPending} onClick={() => queue.mutate({ id: detail.id, title: task.trim() || undefined, verifyPreview: true })}>Verify preview and make PDF</Button>}
      {review && <Button type="button" variant="outline" disabled={queue.isPending || detail.autonomy < 1} onClick={() => queue.mutate({ id: detail.id, title: task.trim() || undefined, review })}>{review === "researchReview" ? "Review research evidence" : "Review Git changes"}</Button>}
    </form>}
    {!sorted.length && <p className="my-5 text-sm text-muted-foreground">{!detail.project ? "Restore the project grant to view scoped work." : filter === "all" ? "No work yet. Assign a review or select Evaluate now." : "No work matches this filter."}</p>}
    <ul className="mt-4 space-y-2">
      {sorted.map((item) => <li key={item.id} id={`work-${item.id}`}>
        <details open={item.id === focused || item.status === "awaiting" || undefined} className="group rounded-xl border bg-background/60">
          <summary className="flex min-h-14 cursor-pointer list-none flex-wrap items-center gap-2 rounded-xl px-4 py-3 [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
            <span className="min-w-0 flex-1 text-sm font-medium">{item.title}</span>
            <span className="text-xs capitalize text-muted-foreground">{item.origin} · Priority {item.priority}</span><StatusBadge status={item.status} />
          </summary>
          <div className="space-y-3 border-t px-4 py-4 text-sm">
            <p className="text-xs text-muted-foreground">Queued {labeledDate(item.createdAt, detail.spec.timezone)}{item.approvalUntil ? ` · Decision expires ${labeledDate(item.approvalUntil, detail.spec.timezone)}` : ""}</p>
            <div className="flex flex-wrap gap-4">
              <Link className="text-primary underline underline-offset-2" href={`/operators/${detail.id}/work/${item.id}`}>Work receipt</Link>
              <a className="text-primary underline underline-offset-2" href={`/api/operators/${detail.id}/work/${item.id}/pdf`}>Download receipt PDF</a>
            </div>
            {item.sourceKey?.startsWith("revision:") && <Link className="text-primary underline underline-offset-2"
              href={`/operators/${detail.id}?tab=work&item=${encodeURIComponent(item.sourceKey.slice("revision:".length))}`}>
              Previous version and review feedback
            </Link>}
            {item.plan && <div>
              <p className="font-medium">Plan</p>
              <ol className="mt-1 flex flex-wrap gap-2">
                {item.plan.steps.map((step, index) => <li className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground" key={step}>
                  {stepNames[step]} {index < item.nextStep ? "✓" : index === item.nextStep ? "· next" : ""}
                </li>)}
              </ol>
            </div>}
            {item.approvalStatus && <div className="rounded-lg border border-primary/25 bg-primary/5 p-3">
              <h3 className="font-medium">{item.websiteBrief ? "Approve a website preview change" : "Publish an internal progress report"}</h3>
              <p className="mt-1 text-muted-foreground">{item.websiteBrief
                ? "Pixie will update and verify the scoped preview using your configured website model. Preview changes can be reviewed in project history."
                : "Creates a low-risk report in this workspace. The project owner can retract it."}</p>
              {item.plan && <p className="mt-1 text-xs text-muted-foreground">Estimated plan cost {money(item.plan.steps.length * item.plan.unitPaise)}</p>}
            </div>}
            {item.websiteBrief && <div>
              <h3 className="mb-1 font-medium">Website brief</h3>
              <p className="whitespace-pre-wrap break-words text-muted-foreground">{item.websiteBrief}</p>
              {detail.project && <Link className="mt-2 inline-block text-primary underline underline-offset-2" href={`/projects/${detail.project.id}`}>Open website project and checks</Link>}
            </div>}
            {item.draft && <div>
              <h3 className="mb-1 font-medium">{item.websiteJobId ? "Website verification" : item.report?.retractedAt ? "Retracted report" : item.report ? "Published report" : "Draft recommendation"}</h3>
              <p className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-sm text-muted-foreground">{item.draft}</p>
            </div>}
            {item.observation && detail.project && <div>
              <h3 className="mb-1 font-medium">Source evidence</h3>
              <Link className="text-primary underline underline-offset-2" href={`/projects/${detail.project.id}`}>{detail.project.name} · project activity</Link>
              {item.observation.job && <p className="mt-1 break-all text-xs text-muted-foreground">Job {item.observation.job.id} · {item.observation.job.status}</p>}
              {item.observation.verification && <p className="mt-1 break-all text-xs text-muted-foreground">Verification {item.observation.verification.id} · {item.observation.verification.outcome ?? "Unclassified"}</p>}
            </div>}
            {(item.reason || item.decisionReason) && <p className="text-muted-foreground">{item.reason ?? item.decisionReason}</p>}
            {item.report?.verifiedAt && !item.report.retractedAt && <p className="text-emerald-300">Verified by Pixie on {labeledDate(item.report.verifiedAt, detail.spec.timezone)}.</p>}
            {item.shadowMatch !== null && <p className="text-muted-foreground">Owner feedback: {item.shadowMatch ? "Agreed" : "Disagreed"}</p>}
            <div className="flex flex-wrap gap-2">
              {item.status === "awaiting" && <>
                <Button size="sm" disabled={change.isPending || detail.status !== "active" || detail.stopped} onClick={() => act(item, "approve")}>{item.websiteBrief ? "Approve website change" : "Approve publication"}</Button>
                <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => showDialog(item, "reject")}>Reject</Button>
                <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => showDialog(item, "requestChanges")}>Request changes</Button>
              </>}
              {usable && item.status === "recommended" && item.plan?.mode === "shadow" && item.shadowMatch === null && <>
                <Button size="sm" variant="secondary" disabled={change.isPending} onClick={() => act(item, "agree")}>Agree</Button>
                <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => act(item, "disagree")}>Disagree</Button>
              </>}
              {usable && open.includes(item.status) && <Button size="sm" variant="ghost" onClick={() => showDialog(item, "prioritize")}>Reprioritize</Button>}
              {usable && open.includes(item.status) && !item.report && !item.websiteJobId && <Button size="sm" variant="ghost" onClick={() => showDialog(item, "dismiss")}>Dismiss</Button>}
              {usable && closed.includes(item.status) && !item.report && <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => act(item, "retry")}>Requeue</Button>}
              {item.websiteBrief && item.status === "recommended" && detail.status === "active" &&
                <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => act(item, "retry")}>Request implementation</Button>}
              {detail.project && item.report && !item.report.retractedAt && <Button size="sm" variant="ghost" onClick={() => showDialog(item, "retract")}>Retract report</Button>}
            </div>
          </div>
        </details>
      </li>)}
    </ul>
    <Dialog open={Boolean(dialog)} onOpenChange={(isOpen) => { if (!isOpen) setDialog(undefined); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{dialog && dialogTitles[dialog.action]}</DialogTitle><DialogDescription>
          {dialog?.action === "requestChanges" ? dialog.item.websiteBrief
            ? "Update the scope or acceptance criteria before approving the website change."
            : `Ask for a different focus or a shorter report. The Operator will collect fresh evidence and request a new approval for ${dialog.item.title}.` : dialog?.item.title}
        </DialogDescription></DialogHeader>
        {dialog?.action === "prioritize" ? <Field label="Priority (0–100)"><Input type="number" min={0} max={100} value={priority} onChange={(event) => setPriority(Number(event.target.value))} /></Field> :
          <Field label="Reason"><Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></Field>}
        <DialogFooter><Button disabled={!dialog || change.isPending || (dialog.action !== "prioritize" && !reason.trim())} onClick={() => {
          if (dialog) change.mutate({ id: detail.id, workId: dialog.item.id, action: dialog.action,
            priority: dialog.action === "prioritize" ? priority : undefined, reason: reason.trim() || undefined });
        }}>Save decision</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
