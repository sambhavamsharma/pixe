"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  GitBranchIcon,
  GlobeIcon,
  MessageSquareIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";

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
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Conversation list.
 *
 * The chat view was a single centred column on an otherwise empty screen; this
 * puts the obvious thing in that space. It is shown for every mode, because the
 * project list previously existed only on the landing page - so switching work
 * meant going back there first.
 */

const MODE_ICON = {
  chat: MessageSquareIcon,
  website: GlobeIcon,
  repo: GitBranchIcon,
} as const;

const isMode = (v: string): v is keyof typeof MODE_ICON => v in MODE_ICON;

/** Buckets matching how people actually look for a past conversation. */
const GROUPS = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"] as const;

const groupFor = (date: Date): (typeof GROUPS)[number] => {
  const days = (Date.now() - new Date(date).getTime()) / 86_400_000;
  if (days < 1) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  return "Older";
};

/**
 * Remembers "don't ask again" for deletes.
 *
 * Per browser, and read through try/catch because storage throws outright in a
 * private window rather than returning null.
 */
const SKIP_CONFIRM_KEY = "pixe:skip-delete-confirm";

const readSkipConfirm = (): boolean => {
  try {
    return window.localStorage.getItem(SKIP_CONFIRM_KEY) === "1";
  } catch {
    return false;
  }
};

const writeSkipConfirm = () => {
  try {
    window.localStorage.setItem(SKIP_CONFIRM_KEY, "1");
  } catch {
    // A preference we cannot persist is not worth failing the delete over.
  }
};

interface Props {
  /** The conversation currently open, highlighted in the list. */
  projectId: string;
}

export const ChatSidebar = ({ projectId }: Props) => {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pendingDelete, setPendingDelete] = useState<
    { id: string; name: string } | null
  >(null);
  const [skipConfirm, setSkipConfirm] = useState(false);
  const [dontAskAgain, setDontAskAgain] = useState(false);

  // Read after mount: localStorage does not exist during SSR.
  useEffect(() => setSkipConfirm(readSkipConfirm()), []);

  // Not suspense: a slow or empty list should never block the conversation.
  const { data: projects, isLoading } = useQuery(
    trpc.projects.getMany.queryOptions(),
  );

  const remove = useMutation(
    trpc.projects.remove.mutationOptions({
      onSuccess: (deleted) => {
        queryClient.invalidateQueries(trpc.projects.getMany.queryOptions());
        toast.success("Conversation deleted");
        // Leaving the user on a page that no longer exists would 404 them.
        if (deleted.id === projectId) router.push("/");
      },
      onError: (error) => toast.error(error.message),
      onSettled: () => setPendingDelete(null),
    }),
  );

  const grouped = GROUPS.map((group) => ({
    group,
    items: (projects ?? []).filter((p) => groupFor(p.updatedAt) === group),
  })).filter((g) => g.items.length > 0);

  return (
    <aside className="flex h-full min-w-0 flex-col bg-sidebar">
      <div className="flex items-center gap-2 px-3 py-3">
        <Link href="/" className="flex items-center gap-2" aria-label="Pixe home">
          <Image src="/logo.svg" alt="" width={18} height={18} />
          <span className="text-sm font-semibold tracking-tight">Pixe</span>
        </Link>
      </div>

      <div className="px-2 pb-2">
        <Link
          href="/"
          className="flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-sm transition-colors hover:bg-accent"
        >
          <PlusIcon className="size-4" />
          New chat
        </Link>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {isLoading && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</p>
        )}

        {!isLoading && !grouped.length && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Nothing here yet.
          </p>
        )}

        {grouped.map(({ group, items }) => (
          <div key={group} className="mb-3">
            <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
              {group}
            </p>

            {items.map((project) => {
              const Icon = isMode(project.mode)
                ? MODE_ICON[project.mode]
                : MessageSquareIcon;
              const isActive = project.id === projectId;

              return (
                <div
                  key={project.id}
                  className={cn(
                    "group/item relative flex items-center rounded-lg transition-colors",
                    isActive ? "bg-accent" : "hover:bg-accent/50",
                  )}
                >
                  <Link
                    href={`/projects/${project.id}`}
                    title={project.name}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 pr-8 text-sm",
                      isActive
                        ? "text-accent-foreground"
                        : "text-muted-foreground group-hover/item:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5 flex-none opacity-70" />
                    <span className="truncate">{project.name}</span>
                  </Link>

                  {/* Revealed on hover, and always reachable by keyboard. */}
                  <button
                    type="button"
                    aria-label={`Delete ${project.name}`}
                    onClick={() => {
                      if (skipConfirm) {
                        remove.mutate({ id: project.id });
                        return;
                      }
                      setPendingDelete({ id: project.id, name: project.name });
                    }}
                    className="absolute right-1 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background/60 hover:text-destructive focus-visible:opacity-100 group-hover/item:opacity-100"
                  >
                    <Trash2Icon className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </nav>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDelete(null);
            setDontAskAgain(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.name} and all of its messages will be removed. This
              cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="flex items-center gap-2">
            <Checkbox
              id="skip-delete-confirm"
              checked={dontAskAgain}
              onCheckedChange={(checked) => setDontAskAgain(checked === true)}
            />
            <Label
              htmlFor="skip-delete-confirm"
              className="text-sm font-normal text-muted-foreground"
            >
              Don&apos;t ask again
            </Label>
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={(e) => {
                // Keep the dialog up until the mutation settles.
                e.preventDefault();
                if (!pendingDelete) return;
                // Only remember it once the delete is actually confirmed.
                if (dontAskAgain) {
                  writeSkipConfirm();
                  setSkipConfirm(true);
                }
                remove.mutate({ id: pendingDelete.id });
              }}
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
};
