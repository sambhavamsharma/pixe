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
  MoreHorizontalIcon,
  PencilIcon,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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

/*
 * Three lists rather than one. Websites, chats and repository work were all
 * interleaved by date, and the list read as a wall of "hi" and "Ember & Oak"
 * where nothing could be found. Each kind of work gets its own tab, with the
 * day groups inside it.
 */
const SECTIONS = [
  { mode: "website", label: "Websites", empty: "No websites yet." },
  { mode: "chat", label: "Chats", empty: "No chats yet." },
  { mode: "repo", label: "GitHub", empty: "No repository changes yet." },
] as const;

type Section = (typeof SECTIONS)[number]["mode"];

/** The tab last looked at, so the history opens where it was left. Per browser. */
const SECTION_KEY = "pixe:history-section";

const readSection = (): Section | null => {
  try {
    const v = window.localStorage.getItem(SECTION_KEY);
    return SECTIONS.some((s) => s.mode === v) ? (v as Section) : null;
  } catch {
    return null;
  }
};

const writeSection = (section: Section) => {
  try {
    window.localStorage.setItem(SECTION_KEY, section);
  } catch {
    // Only a convenience; the tab still switches.
  }
};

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
  /** The conversation currently open, highlighted in the list. None on the home page. */
  projectId?: string;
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
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  // Read after mount: localStorage does not exist during SSR.
  useEffect(() => setSkipConfirm(readSkipConfirm()), []);

  // Not suspense: a slow or empty list should never block the conversation.
  const { data: projects, isLoading } = useQuery(
    trpc.projects.getMany.queryOptions(),
  );

  /*
   * Which tab is open: inside a project, that project's own kind, so it is
   * in view; elsewhere, the one used last. Decided once the list has loaded,
   * since that is when the open project's kind is known.
   */
  const [section, setSection] = useState<Section>("website");
  const [sectionChosen, setSectionChosen] = useState(false);
  useEffect(() => {
    if (sectionChosen) return;
    const current = projectId ? projects?.find((p) => p.id === projectId) : undefined;
    if (projectId && !projects) return;
    const initial = current && isMode(current.mode) ? current.mode : readSection();
    if (initial) setSection(initial);
    setSectionChosen(true);
  }, [projects, projectId, sectionChosen]);

  const chooseSection = (next: Section) => {
    setSection(next);
    writeSection(next);
  };

  const counts = Object.fromEntries(
    SECTIONS.map((s) => [s.mode, (projects ?? []).filter((p) => (isMode(p.mode) ? p.mode : "chat") === s.mode).length]),
  ) as Record<Section, number>;
  const activeSection = SECTIONS.find((s) => s.mode === section) ?? SECTIONS[0];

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

  const rename = useMutation(
    trpc.projects.rename.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries(trpc.projects.getMany.queryOptions());
        // The header reads its name from this query, so it has to refetch too.
        if (projectId) {
          queryClient.invalidateQueries(
            trpc.projects.getOne.queryOptions({ id: projectId }),
          );
        }
      },
      onError: (error) => toast.error(error.message),
      onSettled: () => setRenamingId(null),
    }),
  );

  const startRename = (id: string, name: string) => {
    setDraftName(name);
    setRenamingId(id);
  };

  const commitRename = (id: string, original: string) => {
    const name = draftName.trim();
    // Nothing to do if it was cleared or left alone.
    if (!name || name === original) {
      setRenamingId(null);
      return;
    }
    rename.mutate({ id, name });
  };

  const inSection = (projects ?? []).filter((p) => (isMode(p.mode) ? p.mode : "chat") === section);
  const grouped = GROUPS.map((group) => ({
    group,
    items: inSection.filter((p) => groupFor(p.updatedAt) === group),
  })).filter((g) => g.items.length > 0);

  return (
    <aside className="flex h-full min-w-0 flex-col bg-sidebar">
      <div className="flex items-center gap-2 px-3 py-3">
        <Link href="/" className="flex items-center gap-2" aria-label="Pixe home">
          <Image src="/logo.png" alt="" width={18} height={18} />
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

      <div role="tablist" aria-label="Kind of work" className="mx-2 mb-1 grid grid-cols-3 gap-0.5 rounded-lg border border-border/70 p-0.5">
        {/* Words and counts only: the panel is narrow, and the rows below already carry the icons. */}
        {SECTIONS.map(({ mode, label }) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={section === mode}
            onClick={() => chooseSection(mode)}
            className={cn(
              "flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors",
              section === mode ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="truncate">{label}</span>
            {!isLoading && <span className="tabular-nums opacity-60">{counts[mode]}</span>}
          </button>
        ))}
      </div>

      <nav role="tabpanel" aria-label={activeSection.label} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {isLoading && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</p>
        )}

        {!isLoading && !grouped.length && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {activeSection.empty}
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
                  {renamingId === project.id ? (
                    <div className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-2 pr-1">
                      <Icon className="size-3.5 flex-none opacity-70" />
                      <input
                        autoFocus
                        value={draftName}
                        disabled={rename.isPending}
                        onChange={(e) => setDraftName(e.target.value)}
                        onFocus={(e) => e.target.select()}
                        onBlur={() => commitRename(project.id, project.name)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitRename(project.id, project.name);
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setRenamingId(null);
                          }
                        }}
                        className="min-w-0 flex-1 rounded-md bg-background px-1.5 py-0.5 text-sm outline-none ring-1 ring-ring"
                      />
                    </div>
                  ) : (
                    <>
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
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`Actions for ${project.name}`}
                            className="absolute right-1 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background/60 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 group-hover/item:opacity-100"
                          >
                            <MoreHorizontalIcon className="size-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-36">
                          <DropdownMenuItem
                            onSelect={() => startRename(project.id, project.name)}
                          >
                            <PencilIcon className="size-3.5" />
                            Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => {
                              if (skipConfirm) {
                                remove.mutate({ id: project.id });
                                return;
                              }
                              setPendingDelete({
                                id: project.id,
                                name: project.name,
                              });
                            }}
                          >
                            <Trash2Icon className="size-3.5" />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  )}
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
