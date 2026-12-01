"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CpuIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";

/**
 * After a run fails because no cloud key can be used: the offer to run that
 * message on a local model instead (src/lib/local-fallback.ts).
 *
 * Shows nothing unless the keys really are unusable, so an ordinary failure -
 * a bad build, a timeout - never grows a suggestion to switch provider. The
 * button names the exact model, and pressing it is the confirmation; it runs
 * this one message and changes no setting.
 */
export function LocalFallbackOffer({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data } = useQuery(trpc.projects.localFallback.queryOptions({ projectId }));

  const run = useMutation(
    trpc.projects.runLocally.mutationOptions({
      onSuccess: ({ model }) => {
        toast.success(`Running on ${model}, for this message only.`);
        void queryClient.invalidateQueries(trpc.messages.getMany.queryOptions({ projectId }));
        void queryClient.invalidateQueries(trpc.projects.localFallback.queryOptions({ projectId }));
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  if (!data?.keysDead) return null;

  return (
    <div className="mb-6 ml-10 rounded-lg border bg-muted/30 p-3 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <CpuIcon className="size-4 text-muted-foreground" />
        {data.available ? "Run it on this computer instead?" : "No cloud key works right now"}
      </p>

      {data.available ? (
        <>
          <p className="mt-1 text-xs text-muted-foreground">
            None of your cloud API keys can be used. <code className="text-foreground">{data.model}</code> is
            installed in Ollama and can take this message. Just this one - your Settings stay as they are.
          </p>
          {data.caution && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{data.caution}</p>}
          <Button
            size="sm"
            className="mt-2 h-7 text-xs"
            disabled={run.isPending}
            onClick={() => run.mutate({ projectId, model: data.model! })}
          >
            {run.isPending ? "Starting…" : `Run on ${data.model}`}
          </Button>
        </>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          A local model could take over, but: {data.reason} {data.remedy}
        </p>
      )}
    </div>
  );
}
