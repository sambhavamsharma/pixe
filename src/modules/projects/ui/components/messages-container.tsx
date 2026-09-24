"use client";

import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { MessageCard } from "./message-card";
import { MessageForm } from "./message-form";
import { useEffect, useRef } from "react";
import { Fragment } from "@/generated/client";
import { MessageLoading } from "./message-loading";
import { AgentActivity } from "./agent-activity";
import { ChatLoading } from "./chat-loading";

interface Props {
  projectId: string;
  /** Chat gets a quiet indicator; build modes get the shimmer + activity feed. */
  mode?: string;
  /** Widen the column when the sidebar is collapsed, so the space is used. */
  wide?: boolean;
  activeFragment: Fragment | null;
  setActiveFragment: (fragment: Fragment | null) => void;
}

export const MessagesContainer = ({ 
  projectId,
  mode,
  wide,
  activeFragment,
  setActiveFragment,
}: Props) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastAssistantMessageIdRef = useRef<string | null>(null);
  const trpc = useTRPC();

  const { data: messages } = useSuspenseQuery(
    trpc.messages.getMany.queryOptions(
      { projectId },
      { refetchInterval: 2000 }
    )
  );

  useEffect(() => {
    const lastAssistantMessage = [...messages].reverse().find(
      (message) => message.role === "ASSISTANT"
    );

    if (
      lastAssistantMessage?.fragment &&
      lastAssistantMessage.id !== lastAssistantMessageIdRef.current
    ) {
      setActiveFragment(lastAssistantMessage.fragment);
      lastAssistantMessageIdRef.current = lastAssistantMessage.id;
    }
  }, [messages, setActiveFragment]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const lastMessage = messages[messages.length - 1];
  const isLastMessageUser = lastMessage?.role === "USER";

  /*
   * The stop notice that Resume belongs to.
   *
   * Only the newest one: an older stop has already been superseded by
   * whatever was asked after it, and offering to resume that would restart
   * work the conversation has moved past.
   */
  const lastStoppedId =
    lastMessage?.type === "CANCELLED" ? lastMessage.id : undefined;

  const queryClient = useQueryClient();

  const resume = useMutation(
    trpc.projects.resume.mutationOptions({
      onSuccess: () => {
        // The stop notice is deleted server-side, so the list has to be
        // refetched for the spinner to take its place.
        queryClient.invalidateQueries(
          trpc.messages.getMany.queryOptions({ projectId }),
        );
        queryClient.invalidateQueries(
          trpc.projects.activity.queryOptions({ projectId }),
        );
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 min-h-0 overflow-auto">
        {/* A centred column, so a long reply does not run the full width of a
            wide screen - but wider when the sidebar is away and there would
            otherwise be empty space either side of it. */}
        <div
          className={cn(
            "mx-auto w-full px-6 pt-6",
            wide ? "max-w-6xl" : "max-w-4xl",
          )}
        >
          {messages.map((message) => (
            <MessageCard 
              key={message.id}
              content={message.content}
              role={message.role}
              fragment={message.fragment}
              createdAt={message.createdAt}
              isActiveFragment={activeFragment?.id === message.fragment?.id}
              onFragmentClick={() => setActiveFragment(message.fragment)}
              type={message.type}
              // Only the most recent stop is resumable: an older one has
              // already been superseded by whatever was asked next.
              onResume={
                message.id === lastStoppedId
                  ? () => resume.mutate({ projectId })
                  : undefined
              }
              isResuming={resume.isPending}
            />
          ))}
          {isLastMessageUser &&
            (mode === "chat" ? (
              <ChatLoading />
            ) : (
              <>
                <MessageLoading projectId={projectId} />
                <AgentActivity projectId={projectId} />
              </>
            ))}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="relative px-4 pb-4 pt-1">
        <div className="absolute -top-8 left-0 right-0 h-8 bg-linear-to-b from-transparent to-background pointer-events-none" />
        <div className={cn("mx-auto w-full", wide ? "max-w-6xl" : "max-w-4xl")}>
          {/*
            * The form needs to know a run is in flight so it can offer to stop
            * it. The container already works this out to decide whether to
            * show the loading row, so it is passed down rather than derived
            * twice.
            */}
          <MessageForm
            projectId={projectId}
            mode={mode}
            isRunning={isLastMessageUser}
          />
        </div>
      </div>
    </div>
  );
};