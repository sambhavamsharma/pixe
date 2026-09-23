"use client";

import { useQuery } from "@tanstack/react-query";

import { useTRPC } from "@/trpc/client";

interface Props {
  projectId: string;
}

/**
 * Says what the agent is doing, in a sentence.
 *
 * This used to cycle a list of jokes - "bribing the compiler with false
 * promises" and so on. They were funny once and then actively unhelpful: a
 * build takes minutes, and for all of them the only thing on screen was a
 * rotating gag that carried no information about whether anything was
 * happening or how far along it was.
 *
 * The run already reports every step it takes, so this reads the last one
 * rather than inventing something.
 */

/** Phases the runners emit, as a sentence rather than a label. */
const PHASE_TEXT: Record<string, string> = {
  setup: "Preparing the sandbox…",
  repo: "Cloning the repository…",
  explore: "Reading the codebase…",
  plan: "Working out what to change…",
  scaffold: "Building the header, footer and layout…",
  code: "Writing the code…",
  edit: "Making the changes…",
  verify: "Getting the build to pass…",
  integrate: "Checking the branch merges cleanly…",
  design: "Refining the design…",
  checks: "Running checks…",
  retry: "Rate limited — waiting to retry…",
  done: "Finishing up…",
};

export const MessageLoading = ({ projectId }: Props) => {
  const trpc = useTRPC();

  const { data: events } = useQuery({
    ...trpc.projects.activity.queryOptions({ projectId }),
    refetchInterval: 1500,
  });

  const latest = events?.length ? events[events.length - 1] : null;

  // The phase sentence when we know it; otherwise the step's own label, which
  // is always more specific than anything made up here.
  const text = latest
    ? (PHASE_TEXT[latest.phase] ?? `${latest.label}…`)
    : "Starting…";

  return (
    <div className="group flex flex-col pb-4">
      <div className="flex items-center gap-2">
        <span className="animate-pulse text-base text-muted-foreground">
          {text}
        </span>
      </div>
    </div>
  );
};
