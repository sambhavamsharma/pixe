"use client";

import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpRightIcon, GitCommitHorizontalIcon, LayersIcon, Loader2Icon, RotateCcwIcon, ShieldCheckIcon } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Fragment } from "@/generated/client";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

interface Props {
  projectId: string;
  revision?: number;
  focus?: { checkpointId: string; against: string } | null;
}

const KIND_LABEL: Record<string, string> = {
  "known-good": "Verified checkpoint",
  build: "Build checkpoint",
  "pre-edit": "Before preview edit",
  "pre-run": "Before build",
  "pre-repair": "Before repair",
  "post-repair": "After repair",
  "pre-restore": "Before restore",
  "pre-refinement": "Before visual fix",
};

const dateTime = (date: Date) => new Date(date).toLocaleString(undefined, {
  dateStyle: "medium", timeStyle: "short",
});

const statusLabel = (outcome: string | null) => ({
  verified: "Verified", verified_with_warnings: "Verified with warnings",
  failed: "Checks failed", unverified: "Unverified",
})[outcome ?? ""] ?? "No completed checks";

function Patch({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded bg-muted p-2 text-[11px] leading-relaxed whitespace-pre-wrap break-all">
      {text.split("\n").map((line, i) => (
        <div
          key={i}
          className={cn(
            line.startsWith("+") && !line.startsWith("+++") && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
            line.startsWith("-") && !line.startsWith("---") && "bg-destructive/10 text-destructive",
            line.startsWith("@@") && "text-sky-700 dark:text-sky-400",
          )}
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

export function HistoryPanel({ projectId, revision, focus }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<"versions" | "recovery">(focus ? "recovery" : "versions");
  const [anchor, setAnchor] = useState(revision);
  const [selected, setSelected] = useState<number | undefined>(revision);
  const [recoveryId, setRecoveryId] = useState(focus?.checkpointId);
  const [against, setAgainst] = useState<string | undefined>(focus?.against);
  const [confirm, setConfirm] = useState(false);

  const versionOptions = trpc.quality.versions.infiniteQueryOptions(
    { projectId, atOrBefore: anchor },
    { getNextPageParam: (page) => page.nextCursor },
  );
  const history = useInfiniteQuery({ ...versionOptions, refetchInterval: 5000 });
  const recoveryOptions = trpc.quality.checkpoints.queryOptions({ projectId, include: recoveryId });
  const recovery = useQuery({ ...recoveryOptions, enabled: section === "recovery" });
  const versions = history.data?.pages.flatMap((page) => page.versions) ?? [];
  const index = selected === undefined ? 0 : versions.findIndex((version) => version.generation === selected);
  const version = versions[index];
  const previous = index >= 0 ? versions[index + 1] : undefined;
  const stable = history.data?.pages[0]?.stable;
  const checkpoints = recovery.data ?? [];
  const point = checkpoints.find((item) => item.id === recoveryId) ?? checkpoints[0];
  const isRecovery = section === "recovery";
  const targetId = isRecovery ? point?.id : version?.id;
  const base = against ?? (isRecovery ? "current" : previous ? String(previous.generation) : "");
  const savedBase = !isRecovery ? versions.find((item) => String(item.generation) === base) : undefined;
  const diffFrom = savedBase?.id ?? targetId;
  const diffTo = isRecovery ? base : base === "current" ? base : savedBase ? targetId : undefined;
  const diff = useQuery({
    ...trpc.quality.diff.queryOptions({ projectId, checkpointId: diffFrom ?? "", against: diffTo ?? "" }),
    enabled: Boolean(diffFrom && diffTo),
    refetchInterval: diffTo === "current" ? 5000 : false,
  });

  const restore = useMutation(
    trpc.quality.restore.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Restored as revision ${r.generation}`, {
          description: `${r.written.length} files restored · ${r.deleted.length} removed · ${r.kept.length} additional files kept. Checks will run on the restored version.`,
        });
        void queryClient.invalidateQueries(versionOptions);
        void queryClient.invalidateQueries(recoveryOptions);
        void queryClient.invalidateQueries(trpc.quality.latest.queryOptions({ projectId }));
        void queryClient.invalidateQueries(trpc.projects.liveFiles.queryOptions({ projectId }));
        setSection("versions");
        setAnchor(undefined);
        setSelected(r.generation);
        setAgainst(undefined);
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const showVersions = (generation?: number) => {
    setSection("versions");
    setSelected(generation);
    setAgainst(undefined);
  };

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b px-3 py-2">
        <Button variant={isRecovery ? "ghost" : "secondary"} size="sm" aria-pressed={!isRecovery} onClick={() => showVersions(selected)}>
          <LayersIcon /> Versions
        </Button>
        <Button variant={isRecovery ? "secondary" : "ghost"} size="sm" aria-pressed={isRecovery} onClick={() => { setSection("recovery"); setAgainst(undefined); }}>
          <RotateCcwIcon /> Recovery points
        </Button>
        {anchor !== undefined && !isRecovery && (
          <Button variant="ghost" size="sm" onClick={() => { setAnchor(undefined); showVersions(); }}>Latest versions</Button>
        )}
        {stable && !isRecovery && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => {
            if (!versions.some((item) => item.generation === stable.generation && item.stable)) {
              if (versions.some((item) => item.generation === stable.generation)) {
                setSection("recovery");
                setRecoveryId(stable.id);
                setAgainst(undefined);
                return;
              }
              setAnchor(stable.generation);
            }
            showVersions(stable.generation);
          }}>
            <ShieldCheckIcon className="text-emerald-600 dark:text-emerald-400" /> Stable · R{stable.generation}
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col @lg:flex-row">
        <aside aria-label={isRecovery ? "Recovery points" : "Saved versions"} className="max-h-48 overflow-auto border-b @lg:max-h-none @lg:w-56 @lg:flex-none @lg:border-r @lg:border-b-0">
          {(isRecovery ? recovery.isPending : history.isPending) && <p className="p-3 text-sm text-muted-foreground">Loading history…</p>}
          {(isRecovery ? recovery.error : history.error) && <p role="alert" className="p-3 text-sm text-destructive">{(isRecovery ? recovery.error : history.error)?.message}</p>}
          {!isRecovery && history.isSuccess && !versions.length && <p className="p-3 text-sm text-muted-foreground">Saved revisions appear here after a website build or preview edit.</p>}
          {isRecovery && recovery.isSuccess && !checkpoints.length && <p className="p-3 text-sm text-muted-foreground">No recovery points yet.</p>}
          <ul>
            {!isRecovery && versions.map((item) => (
              <li key={item.generation}>
                <button type="button" aria-pressed={version?.generation === item.generation}
                  className={cn("w-full space-y-1 border-b border-l-2 border-l-transparent px-3 py-3 text-left hover:bg-accent/60", version?.generation === item.generation && "border-l-primary bg-accent")}
                  onClick={() => showVersions(item.generation)}>
                  <span className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                    Revision {item.generation}
                    {item.current && <Badge variant="secondary">Current</Badge>}
                    {item.stable && <Badge variant="outline" className="border-emerald-600/40 text-emerald-700 dark:text-emerald-300">Stable</Badge>}
                  </span>
                  <span className="block truncate text-sm">{item.title}</span>
                  <span className="block text-xs text-muted-foreground">{dateTime(item.createdAt)}</span>
                </button>
              </li>
            ))}
            {isRecovery && checkpoints.map((item) => (
              <li key={item.id}>
                <button type="button" aria-pressed={point?.id === item.id} className={cn("w-full border-b px-3 py-3 text-left text-sm hover:bg-accent/60", point?.id === item.id && "bg-accent")} onClick={() => { setRecoveryId(item.id); setAgainst(undefined); }}>
                  <span className="block">{item.label}</span>
                  <span className="block text-xs text-muted-foreground">{KIND_LABEL[item.kind] ?? item.kind} · {dateTime(item.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
          {!isRecovery && history.hasNextPage && <Button variant="ghost" size="sm" className="m-2" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}><ArrowDownIcon /> Load older versions</Button>}
        </aside>

        <div className="min-w-0 flex-1 overflow-y-auto p-4">
          {targetId && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {isRecovery ? "Recovery point" : `Revision ${version.generation}`}
                  {!isRecovery && <Badge variant={version.outcome === "failed" ? "destructive" : "outline"}>{statusLabel(version.outcome)}</Badge>}
                </div>
                <h3 className="break-words text-lg font-semibold tracking-tight">{isRecovery ? point.label : version.title}</h3>
              </div>
              <Button size="sm" variant="outline" onClick={() => setConfirm(true)} disabled={restore.isPending || (!isRecovery && version.current)}>
                {restore.isPending ? <Loader2Icon className="animate-spin" /> : <RotateCcwIcon />} Restore as new version
              </Button>
            </div>
            {!isRecovery && (
              <div className="space-y-2 rounded-lg border bg-muted/25 p-3 text-sm">
                {version.request && <p className="break-words"><span className="font-medium">Request </span><span className="text-muted-foreground">{version.request}</span></p>}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>{version.fileCount} saved files</span>
                  {version.check && <span>{version.check.passed} checks passed · {version.check.blocking} blocking · {version.check.skipped} skipped</span>}
                  {version.restored !== undefined && <span>Restored from revision {version.restored}</span>}
                  {version.operator && <Link href={version.operator.href} className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4">{version.operator.name}’s work receipt <ArrowUpRightIcon className="size-3" /></Link>}
                </div>
              </div>
            )}
            {!isRecovery && (
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="history-base" className="text-sm font-medium">Compare with</label>
                <select id="history-base" value={base} onChange={(event) => setAgainst(event.target.value)} className="max-w-full rounded-md border bg-background px-2 py-1.5 text-sm">
                  {!previous && <option value="">Select a baseline</option>}
                  {versions.filter((item) => item.generation !== version.generation).map((item) => (
                    <option value={item.generation} key={item.generation}>Revision {item.generation}{item.generation === previous?.generation ? " · Previous saved version" : ""}</option>
                  ))}
                  <option value="current">Live workspace</option>
                </select>
              </div>
            )}
            {!isRecovery && !diffTo && <p className="text-sm text-muted-foreground">{history.hasNextPage ? "Load older versions to compare with an earlier revision." : "Choose another version or the live workspace to see file changes."}</p>}
            {isRecovery && <p className="text-sm text-muted-foreground">{diffTo === "current" ? "Comparing this recovery point with the live workspace." : "Comparing the checkpoints from this repair attempt."}</p>}
            {diffFrom && diffTo && diff.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin" /> Comparing…
              </p>
            )}
            {diff.error && <p role="alert" className="text-sm text-destructive">{diff.error.message}</p>}
            {diffTo && diff.data && (
              <>
                <p className="text-xs text-muted-foreground">
                  {diff.data.modified.length} changed · {diff.data.added.length} added · {diff.data.removed.length} removed ·{" "}
                  {diff.data.unchanged} unchanged
                </p>
                {!diff.data.comparableAssets && <p className="text-xs text-muted-foreground">One or both versions have limited asset coverage. Asset additions and removals are excluded.</p>}
                {diff.data.patches.length === 0 && <p className="text-sm">No changes in the files available for comparison.</p>}
                {diff.data.patches.map((p) => (
                  <details key={p.file} open={diff.data.patches.length <= 4}>
                    <summary className="cursor-pointer text-sm">
                      <span className="font-mono text-xs">{p.file}</span>{" "}
                      <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                        {p.status}
                      </Badge>
                    </summary>
                    <Patch text={p.patch} />
                    {p.truncated && <p className="text-[11px] text-muted-foreground">Diff truncated.</p>}
                  </details>
                ))}
                {diff.data.omitted > 0 && <p className="text-xs text-muted-foreground">…and {diff.data.omitted} more file(s).</p>}
              </>
            )}
          </div>
          )}
        </div>
      </div>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore as a new version?</AlertDialogTitle>
            <AlertDialogDescription>
              Pixe saves the current files as a recovery point and rechecks the restored version. The existing history stays available.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => targetId && restore.mutate({ projectId, checkpointId: targetId })}>Restore files</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function RepoHistoryPanel({ projectId, onOpen }: { projectId: string; onOpen: (fragment: Fragment) => void }) {
  const trpc = useTRPC();
  const { data, isPending, error } = useQuery(trpc.messages.getMany.queryOptions({ projectId }));
  const recorded = new Map<string, Fragment>();
  for (const { fragment } of data ?? []) {
    if (fragment?.commitSha) recorded.set(fragment.commitSha, fragment);
  }
  const commits = [...recorded.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return (
    <div className="h-full space-y-3 overflow-y-auto p-4">
      <h3 className="text-lg font-semibold tracking-tight">Git versions</h3>
      {isPending && <p className="text-sm text-muted-foreground">Loading history…</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      {!isPending && !error && !commits.length && <p className="text-sm text-muted-foreground">Saved commits from Pixe appear here after a repository change.</p>}
      <ul className="divide-y overflow-hidden rounded-lg border empty:hidden">
        {commits.map((commit) => (
          <li key={commit.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-3">
            <div className="min-w-0 space-y-1">
              <p className="flex items-center gap-2 text-sm font-medium"><GitCommitHorizontalIcon className="size-4 flex-none text-muted-foreground" />{commit.title}</p>
              <p className="break-all text-xs text-muted-foreground">{commit.commitSha?.slice(0, 10)} · {commit.branch ?? "Branch unavailable"} · {dateTime(commit.createdAt)}</p>
              <Badge variant={commit.checksPassed === false ? "destructive" : "outline"}>{commit.checksPassed === null ? "No recorded checks" : commit.checksPassed ? "Checks passed" : "Checks failed"}</Badge>
            </div>
            <Button variant="outline" size="sm" onClick={() => onOpen(commit)}>Open diff <ArrowUpRightIcon /></Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
