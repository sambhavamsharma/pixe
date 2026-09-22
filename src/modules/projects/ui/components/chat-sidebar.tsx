"use client";

import Image from "next/image";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  GitBranchIcon,
  GlobeIcon,
  MessageSquareIcon,
  PlusIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * Conversation list for the chat view.
 *
 * The chat layout was a single centred column on an otherwise empty screen.
 * This puts the obvious thing in that space - everything else you have going -
 * so switching conversations does not mean going back to the landing page.
 */

const MODE_ICON = {
  chat: MessageSquareIcon,
  website: GlobeIcon,
  repo: GitBranchIcon,
} as const;

const isMode = (v: string): v is keyof typeof MODE_ICON => v in MODE_ICON;

interface Props {
  /** The conversation currently open, highlighted in the list. */
  projectId: string;
}

export const ChatSidebar = ({ projectId }: Props) => {
  const trpc = useTRPC();
  // Not suspense: an empty or slow list should not block the conversation.
  const { data: projects, isLoading } = useQuery(
    trpc.projects.getMany.queryOptions(),
  );

  return (
    <aside className="flex h-full w-[260px] flex-none flex-col border-r bg-sidebar">
      <div className="flex items-center gap-2 p-3">
        <Link href="/" className="flex items-center gap-2" aria-label="Pixe home">
          <Image src="/logo.svg" alt="" width={20} height={20} />
          <span className="text-sm font-semibold">Pixe</span>
        </Link>
      </div>

      <div className="px-3 pb-2">
        <Link
          href="/"
          className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors hover:bg-accent"
        >
          <PlusIcon className="size-4" />
          New chat
        </Link>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {isLoading && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</p>
        )}

        {!isLoading && !projects?.length && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Nothing here yet.
          </p>
        )}

        {projects?.map((project) => {
          const Icon = isMode(project.mode) ? MODE_ICON[project.mode] : MessageSquareIcon;
          const isActive = project.id === projectId;

          return (
            <Link
              key={project.id}
              href={`/projects/${project.id}`}
              title={project.name}
              className={cn(
                "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <Icon className="size-3.5 flex-none opacity-70" />
              <span className="truncate">{project.name}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
};
