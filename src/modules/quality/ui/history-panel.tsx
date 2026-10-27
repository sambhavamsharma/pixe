"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HistoryIcon, Loader2Icon, RotateCcwIcon, StarIcon } from "lucide-react";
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
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Every version Pixe kept of this project: each verified build, and the state
 * before and after every repair attempt. Any of them can be compared with the
 * current files and put back - the current state is saved first, so a restore
 * can itself be undone.
 */

interface Props {
  projectId: string;
  /** Opened from a repair attempt: which checkpoint to show, and against what. */
  focus?: { checkpointId: string; against: string } | null;
}

const KIND_LABEL: Record<string, string> = {
  "known-good": "Verified",
  build: "Build",
  "pre-repair": "Before repair",
  "post-repair": "After repair",
  "pre-restore": "Before restore",
  "pre-refinement": "Before visual fix",
};

function Patch({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded bg-muted p-2 text-[11px] leading-relaxed">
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

export function HistoryPanel({ projectId, focus }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | null>(focus?.checkpointId ?? null);
  const [against, setAgainst] = useState<string>(focus?.against ?? "current");
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    if (focus) {
      setSelected(focus.checkpointId);
      setAgainst(focus.against);
    }
  }, [focus]);

  const { data: checkpoints, isLoading } = useQuery(trpc.quality.checkpoints.queryOptions({ projectId }));
  const diff = useQuery({
    ...trpc.quality.diff.queryOptions({ projectId, checkpointId: selected ?? "", against }),
    enabled: Boolean(selected),
  });

  const restore = useMutation(
    trpc.quality.restore.mutationOptions({
      onSuccess: (r) => {
        toast.success("Restored", {
          description: `${r.written.length} file(s) put back, ${r.deleted.length} removed${r.kept.length ? `, ${r.kept.length} of your own kept` : ""}. Verify it to clear the export warning.`,
        });
        void queryClient.invalidateQueries(trpc.quality.checkpoints.queryOptions({ projectId }));
        void queryClient.invalidateQueries(trpc.quality.latest.queryOptions({ projectId }));
        void queryClient.invalidateQueries(trpc.projects.liveFiles.queryOptions({ projectId }));
        setAgainst("current");
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const current = checkpoints?.find((c) => c.id === selected);

  return (
    <div className="flex h-full min-h-0">
      <div className="w-64 flex-none overflow-y-auto border-r">
        {isLoading && (
          <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
            <Loader2Icon className="size-4 animate-spin" /> Loading…
          </p>
        )}
        {checkpoints?.length === 0 && (
          <p className="p-3 text-sm text-muted-foreground">No versions yet. One is kept after every verified build and every repair attempt.</p>
        )}
        <ul>
          {checkpoints?.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => {
                  setSelected(c.id);
                  setAgainst("current");
                }}
                aria-pressed={selected === c.id}
                className={cn("w-full border-b px-3 py-2 text-left text-sm hover:bg-accent", selected === c.id && "bg-accent")}
              >
                <span className="flex items-center gap-1.5">
                  {c.knownGood && <StarIcon className="size-3.5 fill-amber-400 text-amber-500" aria-label="Last known good" />}
                  <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                    {KIND_LABEL[c.kind] ?? c.kind}
                  </Badge>
                  <span className="ml-auto text-[11px] text-muted-foreground">{new Date(c.createdAt).toLocaleTimeString()}</span>
                </span>
                <span className="mt-1 block truncate text-xs">{c.label}</span>
                <span className="block text-[11px] text-muted-foreground">
                  {new Date(c.createdAt).toLocaleDateString()} · {c.fileCount} files
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto p-3">
        {!selected && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <HistoryIcon className="size-4" /> Pick a version to see how it differs from the current files.
          </p>
        )}
        {selected && current && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium">{current.label}</h3>
              <span className="text-xs text-muted-foreground">
                compared with {against === "current" ? "the current files" : "a later version"}
              </span>
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => setConfirm(true)} disabled={restore.isPending}>
                {restore.isPending ? <Loader2Icon className="animate-spin" /> : <RotateCcwIcon />} Restore this version
              </Button>
            </div>
            {diff.isLoading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin" /> Comparing…
              </p>
            )}
            {diff.error && <p role="alert" className="text-sm text-destructive">{diff.error.message}</p>}
            {diff.data && (
              <>
                <p className="text-xs text-muted-foreground">
                  {diff.data.modified.length} changed · {diff.data.added.length} added · {diff.data.removed.length} removed ·{" "}
                  {diff.data.unchanged} unchanged
                </p>
                {diff.data.patches.length === 0 && <p className="text-sm">No differences.</p>}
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

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this version?</AlertDialogTitle>
            <AlertDialogDescription>
              The current files are saved as a version first, so you can undo this. Files Pixe wrote that are not in this version are
              removed; files you added yourself are kept. The project will need verifying again before export.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => selected && restore.mutate({ projectId, checkpointId: selected })}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
