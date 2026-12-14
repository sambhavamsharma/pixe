"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import { AUTONOMY, CAPABILITIES, goalsSchema, METRICS, OPERATOR_TYPES, PROJECT_REVIEW_CAPABILITIES, REPORT_ANALYSES, TEMPLATES, specSchema, timezones, type Goal, type OperatorSpec, type ProjectReviewCapability } from "../spec";
import { AvatarPicker, OperatorAvatar } from "./avatar";
import { Field, money, OperatorShell, panel, Problem, selectClass } from "./shared";
import styles from "./studio.module.css";
import type { OperatorSetup } from "./types";

const stages = ["Role", "Mission & goals", "Project access", "Capabilities", "Guardrails", "Review & deploy"];
type Capability = OperatorSpec["capabilities"][number];
type GoalDraft = Omit<Goal, "metric"> & { metric: Goal["metric"] | "" };
type HireDraft = Omit<OperatorSpec, "goals"> & { goals: GoalDraft[] };
const emptyGoal = (): GoalDraft => ({ statement: "", metric: "", target: 0 });
const rolePresets: Record<keyof typeof TEMPLATES, { avatar: OperatorSpec["avatar"]; kind: OperatorSpec["kind"]; tools: Capability[] }> = {
  projectDelivery: { avatar: "comet", kind: "personal", tools: ["publishReport", "goalPacing"] },
  verification: { avatar: "prism", kind: "guardian", tools: ["releaseReadiness"] },
  websiteDelivery: { avatar: "ripple", kind: "enterprise", tools: ["publishReport", "buildWebsite", "releaseReadiness", "previewWatch"] },
  releaseGuardian: { avatar: "moth", kind: "guardian", tools: ["releaseReadiness", "failureTriage"] },
  deliveryCoordinator: { avatar: "petal", kind: "team", tools: ["publishReport", "goalPacing"] },
  incidentTriage: { avatar: "acorn", kind: "guardian", tools: ["failureTriage"] },
  researchAnalyst: { avatar: "moth", kind: "personal", tools: ["researchReview"] },
  gitReviewer: { avatar: "prism", kind: "team", tools: ["gitReview", "failureTriage"] },
};

const defaultSpec = (): HireDraft => ({
  name: "", avatar: "comet", mission: "", goals: [emptyGoal()],
  kind: "personal", autonomy: 1, successorId: "", projectId: "", rhythm: "schedule+event", schedule: "09:00",
  timezone: "Asia/Kolkata", capabilities: ["inspectProject", "draftReport", "publishReport"], monthlyPaise: 50000,
  dailyActions: 40, planDepth: 4, reviewAt: new Date(Date.now() + 89 * 86_400_000).toISOString(), expiresAt: null,
  proactive: false, weeklyReport: false, publishPolicy: "approval", internalDataOnly: true,
});

function Wizard({ setup, initial, editId }: { setup: OperatorSetup; initial?: OperatorSpec; editId?: string }) {
  const trpc = useTRPC();
  const cache = useQueryClient();
  const router = useRouter();
  const [stage, setStage] = useState(0);
  const [spec, setSpec] = useState<HireDraft>(initial ?? defaultSpec());
  const [id, setId] = useState(editId);
  const [attested, setAttested] = useState(Boolean(initial));
  const [model, setModel] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [websiteName, setWebsiteName] = useState("");
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  const propose = useMutation(trpc.operator.propose.mutationOptions());
  const save = useMutation(trpc.operator.saveDraft.mutationOptions());
  const deploy = useMutation(trpc.operator.deploy.mutationOptions());
  const createWebsite = useMutation(trpc.operator.createWebsiteProject.mutationOptions({
    onSuccess: async (project) => {
      setSpec((current) => ({ ...current, projectId: project.id }));
      setWebsiteName("");
      await cache.invalidateQueries({ queryKey: trpc.operator.setup.queryKey() });
    },
    onError: (failure) => setError(failure.message),
  }));
  const set = <Key extends keyof HireDraft>(key: Key, value: HireDraft[Key]) => setSpec((current) => ({ ...current, [key]: value }));
  const busy = save.isPending || deploy.isPending || propose.isPending || createWebsite.isPending;

  const proposal = async (refine: boolean) => {
    setError("");
    setHint("");
    try {
      const goals = goalsSchema.safeParse(spec.goals);
      const result = await propose.mutateAsync({
        mission: spec.mission, useModel: model, feedback: refine ? feedback : undefined,
        current: refine && goals.success ? { name: spec.name, mission: spec.mission, goals: goals.data } : undefined,
      });
      setSpec((current) => ({ ...current, name: result.name, mission: result.mission,
        goals: result.source === "model" ? result.goals : current.goals }));
      setHint(result.source === "fallback" ? "The configured model did not return a valid draft. You can edit the fields below." :
        refine ? "Refinement applied to the draft." : result.source === "model" ? "Draft goals are ready for review." : "Draft name and mission are ready.");
      if (result.source !== "fallback") setFeedback("");
      setStage(1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not draft the specification.");
    }
  };

  const updateGoal = (index: number, goal: Partial<GoalDraft>) =>
    set("goals", spec.goals.map((item, i) => i === index ? { ...item, ...goal } : item));

  const submit = async (shouldDeploy: boolean) => {
    setError("");
    const validation = specSchema.safeParse({ ...spec, internalDataOnly: attested });
    if (!validation.success) {
      const issue = validation.error.issues[0];
      if (issue.path[0] === "goals") {
        setStage(1);
        setError("Write a goal, choose its metric, and enter a monthly target between 1 and 10,000.");
      } else {
        setError(`${String(issue.path[0] ?? "Specification")}: ${issue.message}`);
      }
      return;
    }
    try {
      const saved = await save.mutateAsync({ id, spec: validation.data });
      setId(saved.id);
      if (shouldDeploy) await deploy.mutateAsync({ id: saved.id });
      await cache.invalidateQueries({ queryKey: trpc.operator.pathKey() });
      router.push(`/operators/${saved.id}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the Operator.");
    }
  };

  const bind = (name: OperatorSpec["capabilities"][number], enabled: boolean) => {
    const selected = new Set(spec.capabilities);
    if (enabled) selected.add(name);
    else {
      selected.delete(name);
      if (name === "draftReport") for (const dependent of ["publishReport", ...REPORT_ANALYSES] as const) selected.delete(dependent);
    }
    set("capabilities", [...selected]);
  };

  return <>
    <div className={cn("mb-6", styles.hero)}>
      <div className="min-w-0">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-5xl">{editId ? "Edit Operator draft" : "Hire an Operator"}</h1>
        <p className="mt-2 max-w-lg text-sm">Choose a role, give your Operator a name, and set what it can do for your project.</p>
      </div>
      <OperatorAvatar avatar={spec.avatar} active />
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-[205px_minmax(0,1fr)]">
      <nav aria-label="Hire progress" className={cn("grid-cols-3 rounded-2xl border bg-card/70 p-2 lg:sticky lg:top-5 lg:grid-cols-1", styles.stepNav)}>
        {stages.map((name, index) => <button type="button" key={name} aria-current={index === stage ? "step" : undefined}
          onClick={() => { setError(""); setStage(index); }} className={cn(
            "flex min-h-10 items-center gap-2 rounded-lg px-2 py-2 text-left text-xs sm:px-3 sm:text-sm", index === stage ? "font-semibold" : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}>
          {index < stage && <Check className="size-3.5" aria-hidden />}{name}
        </button>)}
      </nav>
      <section className={cn(panel, styles.stageCard)}>
        <h2 className="mb-5 text-xl font-semibold">{stages[stage]}</h2>
        {stage === 0 && <div className="space-y-4">
          <div className="grid gap-2">
            {(Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[]).map((key) => <button key={key} type="button"
              onClick={() => {
                const { avatar, kind, tools } = rolePresets[key];
                const { name, mission } = TEMPLATES[key];
                setSpec((current) => ({ ...current, name, mission, avatar, kind, autonomy: OPERATOR_TYPES[kind].level,
                  proactive: tools.some((tool) => tool in PROJECT_REVIEW_CAPABILITIES) || kind === "guardian", weeklyReport: kind === "team",
                  publishPolicy: kind === "guardian" ? "blocked" : "approval", capabilities: ["inspectProject", "draftReport", ...tools] }));
                setStage(1);
              }}
              className={styles.roleCard}>
              <OperatorAvatar avatar={rolePresets[key].avatar} />
              <span className="min-w-0"><span className="block text-sm font-semibold">{TEMPLATES[key].name}</span>
                <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{TEMPLATES[key].mission}</span></span>
              <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>)}
          </div>
          <Field label="Describe the responsibility">
            <Textarea value={spec.mission} rows={4} maxLength={1500} placeholder="Track our release verification and flag jobs that need a review."
              onChange={(event) => set("mission", event.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={model} onChange={(event) => setModel(event.target.checked)} /> Draft using my configured Pixie model</label>
          <Button variant="secondary" disabled={busy || spec.mission.trim().length < 10} onClick={() => void proposal(false)}>{propose.isPending ? "Drafting…" : "Generate specification"}</Button>
        </div>}
        {stage === 1 && <div className="space-y-4">
          <Field label="Operator name"><Input value={spec.name} maxLength={80} onChange={(event) => set("name", event.target.value)} /></Field>
          <AvatarPicker value={spec.avatar} onChange={(avatar) => set("avatar", avatar)} />
          <Field label="Mission"><Textarea value={spec.mission} rows={3} maxLength={1500} onChange={(event) => set("mission", event.target.value)} /></Field>
          <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-medium">Monthly goals</legend>
            {spec.goals.map((goal, index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,5rem)] items-end gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.1fr)_80px_auto]">
              <div className="col-span-2 sm:col-span-1"><Field label={index === 0 ? "Goal" : `Goal ${index + 1}`}><Input placeholder="What do you want to achieve?" value={goal.statement} maxLength={240} onChange={(event) => updateGoal(index, { statement: event.target.value })} /></Field></div>
              <Field label="Metric"><select className={selectClass} value={goal.metric} onChange={(event) => updateGoal(index, { metric: event.target.value as GoalDraft["metric"] })}>
                <option value="" disabled>Choose a metric</option>
                {Object.entries(METRICS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></Field>
              <Field label="Target"><Input type="number" min={1} max={10000} value={goal.target || ""} onChange={(event) => updateGoal(index, { target: Number(event.target.value) })} /></Field>
              {spec.goals.length > 1 && <Button variant="ghost" size="icon" className="col-start-2 justify-self-end sm:col-start-auto" aria-label={`Remove goal ${index + 1}`} onClick={() => set("goals", spec.goals.filter((_, i) => i !== index))}><X aria-hidden /></Button>}
            </div>)}
            <Button size="sm" variant="outline" disabled={spec.goals.length >= 6} onClick={() => set("goals", [...spec.goals, emptyGoal()])}><Plus aria-hidden /> Add goal</Button>
          </fieldset>
          <div className="space-y-2 border-t pt-3">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={model} onChange={(event) => setModel(event.target.checked)} /> Refine using my configured Pixie model</label>
            {model && <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[180px] flex-1"><Field label="What should change?"><Input value={feedback} maxLength={800} onChange={(event) => setFeedback(event.target.value)} /></Field></div>
              <Button variant="secondary" disabled={busy || !feedback.trim() || !spec.name.trim()} onClick={() => void proposal(true)}>Apply feedback</Button>
            </div>}
            {hint && <p role="status" className="text-sm text-muted-foreground">{hint}</p>}
          </div>
        </div>}
        {stage === 2 && <div className="space-y-4">
          <Field label="Operator type" description="Each type uses the project grant you choose below.">
            <select className={selectClass} value={spec.kind} onChange={(event) => {
              const kind = event.target.value as OperatorSpec["kind"];
              setSpec((current) => ({ ...current, kind, autonomy: OPERATOR_TYPES[kind].level,
                publishPolicy: kind === "guardian" ? "blocked" : "approval", weeklyReport: kind === "team", proactive: kind === "guardian" || current.proactive }));
            }}>{Object.entries(OPERATOR_TYPES).map(([kind, { name }]) => <option key={kind} value={kind}>{name}</option>)}</select>
          </Field>
          <p className="rounded-xl border border-violet-400/20 bg-violet-400/10 px-3 py-2.5 text-sm">{OPERATOR_TYPES[spec.kind].description}</p>
          <Field label="Scoped project" description="The Operator reads job and verification summaries for this project.">
            <select className={selectClass} value={spec.projectId} onChange={(event) => set("projectId", event.target.value)}>
              <option value="">Select a project</option>{setup.projects.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}
            </select>
          </Field>
          {spec.capabilities.includes("buildWebsite") && <form className="flex flex-wrap items-end gap-2 rounded-xl border p-3"
            onSubmit={(event) => { event.preventDefault(); setError(""); createWebsite.mutate({ name: websiteName.trim() }); }}>
            <div className="min-w-[180px] flex-1"><Field label="New website project" description="Creates an empty preview workspace for your first approved brief.">
              <Input value={websiteName} onChange={(event) => setWebsiteName(event.target.value)} maxLength={80} placeholder="Cedar Class Studio" />
            </Field></div>
            <Button type="submit" variant="outline" disabled={busy || websiteName.trim().length < 2}>Create website workspace</Button>
          </form>}
          {!setup.projects.length && !spec.capabilities.includes("buildWebsite") && <Link href="/" className="text-sm text-primary underline">Create a Pixie project</Link>}
          {setup.local ? <Field label="Successor profile" description="Choose the person who can take responsibility if you leave.">
            <select className={selectClass} value={spec.successorId} onChange={(event) => set("successorId", event.target.value)}>
              <option value="">Select a profile</option>{setup.successors.map((profile) => <option value={profile.userId} key={profile.userId}>{profile.name}</option>)}
            </select>
          </Field> : <Field label="Successor account ID"><Input value={spec.successorId} onChange={(event) => set("successorId", event.target.value)} /></Field>}
          {setup.local && !setup.successors.length && <Link href="/profiles" target="_blank" className="text-sm text-primary underline">Open Pixie profiles to add a successor</Link>}
          <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <input type="checkbox" className="mt-1 accent-primary" checked={attested} onChange={(event) => setAttested(event.target.checked)} />
            This is an internal project and the Operator’s inputs contain only internal business data.
          </label>
        </div>}
        {stage === 3 && <div className={styles.options}>
          {Object.entries(CAPABILITIES).map(([key, label]) => {
            const name = key as OperatorSpec["capabilities"][number];
            const needsDraft = name === "publishReport" || REPORT_ANALYSES.some((capability) => capability === name);
            const projectMode = setup.projects.find((project) => project.id === spec.projectId)?.mode;
            const review = name in PROJECT_REVIEW_CAPABILITIES ? PROJECT_REVIEW_CAPABILITIES[name as ProjectReviewCapability] : null;
            const modeMismatch = Boolean(review && projectMode && projectMode !== review.mode);
            if (modeMismatch && !spec.capabilities.includes(name)) return null;
            return <label key={key} className={styles.choice}>
              <input type="checkbox" checked={spec.capabilities.includes(name)}
                disabled={name === "inspectProject" || (needsDraft && !spec.capabilities.includes("draftReport"))}
                onChange={(event) => bind(name, event.target.checked)} />
              <span>{label}{review && <small className="mt-1 block text-muted-foreground">{modeMismatch ? `Requires a ${review.mode === "chat" ? "research or chat" : review.mode} project.` : review.outcome}</small>}</span>
            </label>;
          })}
        </div>}
        {stage === 4 && <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Autonomy"><select className={selectClass} value={spec.autonomy} onChange={(event) => {
              const autonomy = Number(event.target.value);
              setSpec((current) => ({ ...current, autonomy, publishPolicy: autonomy < 3 && current.publishPolicy === "auto" ? "approval" :
                autonomy === 4 && current.publishPolicy === "approval" ? "auto" : current.publishPolicy }));
            }}>
              {AUTONOMY.map(({ name }, i) => <option key={name} value={i}>Level {i} · {name}</option>)}
            </select></Field>
            <Field label="Internal report publication"><select className={selectClass} value={spec.publishPolicy}
              onChange={(event) => set("publishPolicy", event.target.value as OperatorSpec["publishPolicy"])}>
              <option value="approval">Require project owner approval</option>
              <option value="blocked">Block publication</option>
              <option value="auto" disabled={spec.autonomy < 3}>Automatic at Level 3 or 4</option>
            </select></Field>
            <p className="rounded-xl border border-violet-400/20 bg-violet-400/10 px-3 py-2.5 text-sm sm:col-span-2">{AUTONOMY[spec.autonomy]?.description}</p>
            <Field label="Trigger"><select className={selectClass} value={spec.rhythm} onChange={(event) => set("rhythm", event.target.value as OperatorSpec["rhythm"])}>
              <option value="schedule+event">Schedule and project jobs</option><option value="schedule">Schedule</option><option value="event">Project jobs</option>
            </select></Field>
            <Field label="Timezone"><select className={selectClass} value={spec.timezone} onChange={(event) => set("timezone", event.target.value)}>
              {timezones.map((zone) => <option key={zone}>{zone}</option>)}
            </select></Field>
            {spec.rhythm !== "event" && <>
              <Field label="Local evaluation time"><Input type="time" value={spec.schedule.split("@")[0]} onChange={(event) => set("schedule", event.target.value + (spec.schedule.includes("@") ? `@${spec.schedule.split("@")[1]}` : ""))} /></Field>
              <Field label="Frequency"><select className={selectClass} value={spec.schedule.split("@")[1] ?? ""} onChange={(event) => set("schedule", spec.schedule.split("@")[0] + (event.target.value ? `@${event.target.value}` : ""))}>
                <option value="">Daily</option>{["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((day, i) => <option key={day} value={i}>Every {day}</option>)}
              </select></Field>
            </>}
            <Field label="Monthly budget (INR)" description={`Configured cost per action: ${money(setup.costPaise)}.`}>
              <Input type="number" min={0} step="0.01" value={spec.monthlyPaise / 100} onChange={(event) => set("monthlyPaise", Math.round(Number(event.target.value) * 100))} />
            </Field>
            <Field label="Actions per day"><Input type="number" min={1} max={10000} value={spec.dailyActions} onChange={(event) => set("dailyActions", Number(event.target.value))} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={spec.proactive} onChange={(event) => set("proactive", event.target.checked)} /> Queue work when monthly project goals fall behind pace</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={spec.weeklyReport} onChange={(event) => set("weeklyReport", event.target.checked)} /> Prepare a weekly outcome report on Monday</label>
          <details className="group rounded-xl border bg-background px-3 py-2.5">
            <summary className="flex list-none cursor-pointer items-center justify-between text-sm font-medium">Advanced limits <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden /></summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <Field label="Maximum plan steps"><Input type="number" min={1} max={4} value={spec.planDepth} onChange={(event) => set("planDepth", Number(event.target.value))} /></Field>
              <Field label="Review date"><Input type="date" value={spec.reviewAt.slice(0, 10)} onChange={(event) => set("reviewAt", event.target.value ? `${event.target.value}T12:00:00.000Z` : "")} /></Field>
              <Field label="Expiry date (optional)"><Input type="date" value={spec.expiresAt?.slice(0, 10) ?? ""} onChange={(event) => set("expiresAt", event.target.value ? `${event.target.value}T23:59:00.000Z` : null)} /></Field>
            </div>
          </details>
        </div>}
        {stage === 5 && <div className="space-y-5">
          <div className="rounded-xl border bg-background p-4">
            <h3 className="flex items-center gap-2 font-medium"><OperatorAvatar avatar={spec.avatar} />{spec.name || "Operator name required"}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{spec.mission || "Add a mission before deploying."}</p>
            <ul className="mt-3 list-inside list-disc space-y-1 text-sm">{spec.goals.map((goal, i) => <li key={i}>{goal.statement || "Goal to complete"}{goal.metric && goal.target > 0 ? ` · ${goal.target} per month` : ""}</li>)}</ul>
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Project grant</dt><dd>{setup.projects.find((project) => project.id === spec.projectId)?.name ?? "Choose a project"}</dd></div>
            <div><dt className="text-muted-foreground">Successor</dt><dd>{setup.successors.find((profile) => profile.userId === spec.successorId)?.name ?? (spec.successorId || "Choose a successor")}</dd></div>
            <div><dt className="text-muted-foreground">Operator type</dt><dd>{OPERATOR_TYPES[spec.kind].name} · Level {spec.autonomy}</dd></div>
            <div><dt className="text-muted-foreground">Monthly budget</dt><dd>{money(spec.monthlyPaise)} · {spec.dailyActions} actions/day</dd></div>
            <div><dt className="text-muted-foreground">Data approval</dt><dd>{attested ? "Internal data confirmed" : "Confirm internal data use"}</dd></div>
            <div><dt className="text-muted-foreground">Publication</dt><dd className="capitalize">{spec.publishPolicy}</dd></div>
          </dl>
          <p className="rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-sm">
            {spec.autonomy >= 3 ? `A second administrator reviews deployment before Level 2 Shadow. ${spec.autonomy === 4 ? "Level 4 opens after active Level 3 and a separate promotion review." : "Level 3 opens after the active Level 2 review period."}` :
              "Deployment starts in Shadow for 14 days. The Operator can collect evidence and prepare recommendations."}
          </p>
        </div>}
        {error && <Problem>{error}</Problem>}
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t pt-4">
          <Button variant="ghost" disabled={stage === 0 || busy} onClick={() => { setError(""); setStage(stage - 1); }}><ArrowLeft aria-hidden /> Back</Button>
          {stage < stages.length - 1 ? <Button variant="secondary" disabled={busy} onClick={() => { setError(""); setStage(stage + 1); }}>Continue <ArrowRight aria-hidden /></Button>
            : <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={() => void submit(false)}>Save draft</Button>
              <Button disabled={busy} onClick={() => void submit(true)}>{busy ? "Saving…" : "Deploy in Shadow"}</Button>
            </div>}
        </div>
      </section>
    </div>
  </>;
}

export function HireOperator({ editId }: { editId?: string }) {
  const trpc = useTRPC();
  const setup = useQuery(trpc.operator.setup.queryOptions());
  const existing = useQuery(trpc.operator.detail.queryOptions({ id: editId ?? "" }, { enabled: Boolean(editId) }));
  const error = setup.error ?? existing.error;
  return <OperatorShell>
    {error ? <Problem>{error.message}</Problem> : setup.data && (!editId || existing.data) ?
      existing.data && existing.data.status !== "draft" ? <Problem>Only drafts can be edited.</Problem> :
        <Wizard setup={setup.data} initial={existing.data?.spec} editId={editId} />
      : <p role="status" className="text-sm text-muted-foreground">Loading hire wizard…</p>}
  </OperatorShell>;
}
