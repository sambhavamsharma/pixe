"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PinIcon, PinOffIcon, SparklesIcon, Trash2Icon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useTRPC } from "@/trpc/client";
import { cn } from "@/lib/utils";

/**
 * The saved-component gallery: what earlier builds produced and kept.
 *
 * The harvest only ever adds, so this is the half that lets the memory get
 * better rather than only bigger - pin the ones worth reusing, delete the
 * ones that were not. Pinning is not cosmetic: it outranks usage in the
 * retrieval scorer, so a pinned component is what the next build is handed.
 */
export function ComponentGallery() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [kind, setKind] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);

  const listOptions = trpc.components.list.queryOptions(kind ? { kind } : undefined);
  const { data: components, isLoading } = useQuery(listOptions);

  // Every kind present, taken from the unfiltered list so the filter row does
  // not vanish the moment a filter is applied.
  const { data: all } = useQuery(trpc.components.list.queryOptions(undefined));
  const router = useRouter();
  // A starter is what the user pinned: the components they have said are good.
  const pinned = (all ?? []).filter((c) => c.pinned).slice(0, 6);
  const kinds = [...new Set((all ?? []).map((c) => c.kind))].sort();

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: trpc.components.list.queryKey() });

  const setPinned = useMutation(
    trpc.components.setPinned.mutationOptions({
      onSuccess: invalidate,
      onError: (error) => toast.error(error.message),
    }),
  );

  const remove = useMutation(
    trpc.components.remove.mutationOptions({
      onSuccess: () => {
        toast.success("Deleted");
        setConfirmDelete(null);
        invalidate();
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const { data: source } = useQuery({
    ...trpc.components.source.queryOptions({ id: expanded ?? "" }),
    enabled: Boolean(expanded),
  });

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  if (!all?.length) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center">
        <p className="text-sm font-medium">Nothing saved yet</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Components are kept automatically when a website build finishes and
          every page renders. Build a site and they will show up here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 p-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Start a site from your pinned components</p>
          <p className="text-xs text-muted-foreground">
            {pinned.length
              ? `${pinned.map((c) => c.name).join(", ")} - the new site is built around them.`
              : "Pin the components you like, and start new sites from them."}
          </p>
        </div>
        <Button
          size="sm"
          disabled={!pinned.length}
          onClick={() => router.push(`/?starter=${pinned.map((c) => c.id).join(",")}`)}
        >
          <SparklesIcon className="size-3.5" /> New site from {pinned.length || "pinned"}
        </Button>
      </div>

      {kinds.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          <FilterChip active={kind === null} onClick={() => setKind(null)}>
            All ({all.length})
          </FilterChip>
          {kinds.map((k) => (
            <FilterChip key={k} active={kind === k} onClick={() => setKind(k)}>
              {k} ({all.filter((c) => c.kind === k).length})
            </FilterChip>
          ))}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {(components ?? []).map((component) => {
          const isOpen = expanded === component.id;
          return (
            <Card key={component.id} className={cn(isOpen && "ring-1 ring-ring")}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-start justify-between gap-2 text-sm">
                  <span className="flex items-center gap-1.5">
                    {component.pinned && <PinIcon className="size-3 text-sky-500" />}
                    {component.name}
                  </span>
                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                    {component.kind}
                  </Badge>
                </CardTitle>
                <p className="text-xs text-muted-foreground">{component.summary}</p>
              </CardHeader>

              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span>{component.lineCount} lines</span>
                  {component.usedCount > 0 && <span>reused {component.usedCount}×</span>}
                  {component.styleKey && <span>{component.styleKey}</span>}
                  {component.deps.length > 0 && <span>{component.deps.join(", ")}</span>}
                </div>

                <pre className="max-h-32 overflow-hidden rounded-md bg-muted p-2 text-[10px] leading-relaxed text-muted-foreground">
                  <code>{isOpen && source ? source.source : component.preview}</code>
                </pre>

                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => setExpanded(isOpen ? null : component.id)}
                  >
                    {isOpen ? "Less" : "View source"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={setPinned.isPending}
                    onClick={() =>
                      setPinned.mutate({ id: component.id, pinned: !component.pinned })
                    }
                  >
                    {component.pinned ? (
                      <>
                        <PinOffIcon className="size-3" /> Unpin
                      </>
                    ) : (
                      <>
                        <PinIcon className="size-3" /> Pin
                      </>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-7 text-xs text-muted-foreground hover:text-destructive"
                    onClick={() =>
                      setConfirmDelete({ id: component.id, name: component.name })
                    }
                    aria-label={`Delete ${component.name}`}
                  >
                    <Trash2Icon className="size-3" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <AlertDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => !open && setConfirmDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirmDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It will no longer be offered to future builds. Sites already built
              with it are unaffected — this only removes it from the memory.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => confirmDelete && remove.mutate({ id: confirmDelete.id })}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border px-2.5 py-1 text-xs transition-colors",
        active
          ? "border-foreground bg-foreground text-background"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
