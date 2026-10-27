"use client";

import { useCallback, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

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
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import { cn } from "@/lib/utils";

/**
 * The warning before a run that the day's free requests probably cannot
 * finish (see src/lib/request-quota.ts). A build that stops at turn 12 with a
 * 429 costs the requests it used and leaves nothing to show; saying so first
 * lets the user switch to Fast, wait for the reset, or go ahead knowingly.
 */

export type RunKind = "website" | "repo" | "chat";
export type Speed = "fast" | "polished";
export type GuardAnswer = "go" | "fast" | "cancel";

const perRunKey = (kind: RunKind, speed: Speed) => (kind === "website" ? `website-${speed}` : kind);

const resetTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

interface Pending {
  kind: RunKind;
  speed: Speed;
  remaining: number;
  limit: number;
  needed: number;
  fastNeeded: number;
  resetsAt: string;
  assumed: boolean;
  resolve: (answer: GuardAnswer) => void;
}

export function useQuotaGuard() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const answered = useRef(false);

  const guard = useCallback(
    async (kind: RunKind, speed: Speed = "polished"): Promise<GuardAnswer> => {
      // Fresh numbers: a build that just finished spent a lot of them.
      const quota = await queryClient
        .fetchQuery({ ...trpc.settings.quota.queryOptions(), staleTime: 0, retry: false })
        .catch(() => null);
      if (!quota?.tracked || quota.remaining === null || quota.dailyLimit === null) return "go";
      const needed = quota.perRun[perRunKey(kind, speed)] ?? 1;
      if (quota.remaining >= needed) return "go";
      answered.current = false;
      return new Promise<GuardAnswer>((resolve) =>
        setPending({
          kind,
          speed,
          remaining: quota.remaining!,
          limit: quota.dailyLimit!,
          needed,
          fastNeeded: quota.perRun["website-fast"] ?? needed,
          resetsAt: quota.resetsAt,
          assumed: quota.limitSource === "assumed",
          resolve,
        }),
      );
    },
    [queryClient, trpc],
  );

  const close = (answer: GuardAnswer) => {
    if (!pending || answered.current) return;
    answered.current = true;
    pending.resolve(answer);
    setPending(null);
  };

  const canGoFast = pending?.kind === "website" && pending.speed === "polished" && pending.fastNeeded < pending.needed;

  const dialog = (
    <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && close("cancel")}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pending?.remaining === 0 ? "No free requests left today" : "This may not finish today"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pending &&
              `About ${pending.remaining} of today's ${pending.limit} free model requests are left` +
                `${pending.assumed ? " (the usual free-tier allowance; your provider did not say)" : ""}. ` +
                `A ${pending.kind === "website" ? `${pending.speed} website build` : pending.kind === "repo" ? "repo change" : "reply"} ` +
                `here usually takes about ${pending.needed}, so it would likely stop partway with a rate-limit error. ` +
                `The allowance resets at ${resetTime(pending.resetsAt)}.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => close("cancel")}>Wait</AlertDialogCancel>
          {canGoFast && (
            <Button variant="outline" onClick={() => close("fast")}>
              Use Fast (~{pending?.fastNeeded})
            </Button>
          )}
          <AlertDialogAction onClick={() => close("go")}>Start anyway</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { guard, dialog };
}

/** "32 left today", shown next to the send button when the provider has a daily allowance. */
export function QuotaBadge({ className }: { className?: string }) {
  const trpc = useTRPC();
  const { data } = useQuery({ ...trpc.settings.quota.queryOptions(), retry: false, refetchInterval: 60_000 });
  if (!data?.tracked || data.remaining === null) return null;
  const low = data.remaining < (data.perRun["website-polished"] ?? 30);
  return (
    <span
      className={cn("whitespace-nowrap text-[10px] tabular-nums", low ? "text-amber-400" : "text-muted-foreground", className)}
      title={`Free model requests left today, out of ${data.dailyLimit}. Resets at ${resetTime(data.resetsAt)}.`}
    >
      {data.remaining} requests left today
    </span>
  );
}

/** Fast / Polished, as a two-way switch. */
export function SpeedToggle({
  value,
  onChange,
  disabled,
  className,
}: {
  value: Speed;
  onChange: (speed: Speed) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label="Build speed" className={cn("inline-flex items-center rounded-lg border p-0.5 text-[11px]", className)}>
      {(["fast", "polished"] as const).map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={value === s}
          disabled={disabled}
          title={
            s === "fast"
              ? "Fast: no design pass, one visual review, model-free repairs - about half the model calls"
              : "Polished: a design pass, up to two visual reviews and model repairs"
          }
          onClick={() => onChange(s)}
          className={cn(
            "rounded-md px-2 py-0.5 capitalize transition-colors disabled:opacity-50",
            value === s ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {s}
        </button>
      ))}
    </div>
  );
}
