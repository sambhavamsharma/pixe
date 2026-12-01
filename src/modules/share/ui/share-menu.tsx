"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, GlobeIcon, Loader2Icon, Share2Icon, WifiIcon } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTRPC } from "@/trpc/client";

/**
 * Share the live preview: a link for devices on the same network (only when
 * PIXE_PREVIEW_HOST opens previews to it), which works
 * with nothing installed, and an opt-in public link through a Cloudflare quick
 * tunnel. See src/lib/share.ts.
 */

function CopyRow({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1.5">
      <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-[11px]">{url}</code>
      <Button
        size="icon"
        variant="ghost"
        className="size-7 shrink-0"
        aria-label={`Copy ${url}`}
        onClick={() => {
          void navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
}

export function ShareMenu({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirmPublic, setConfirmPublic] = useState(false);

  const info = useQuery({ ...trpc.share.info.queryOptions({ projectId }), enabled: open });
  const refresh = () => queryClient.invalidateQueries(trpc.share.info.queryOptions({ projectId }));

  const startPublic = useMutation(
    trpc.share.startPublic.mutationOptions({
      onSuccess: () => {
        toast.success("Public link is live until you stop it, or Pixe closes.");
        void refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const stopPublic = useMutation(
    trpc.share.stopPublic.mutationOptions({
      onSuccess: () => {
        toast.success("Stopped sharing publicly.");
        void refresh();
      },
    }),
  );

  const data = info.data;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <Hint text="Share the preview" side="bottom" align="start">
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" aria-label="Share the preview">
              <Share2Icon />
            </Button>
          </PopoverTrigger>
        </Hint>
        <PopoverContent align="end" className="w-80 space-y-3">
          {info.isLoading || !data ? (
            <p className="text-xs text-muted-foreground">Checking…</p>
          ) : !data.supported ? (
            <p className="text-xs text-muted-foreground">{data.reason}</p>
          ) : !data.running ? (
            <p className="text-xs text-muted-foreground">
              The preview is not running yet. Once it shows in the frame, it can be shared.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <p className="flex items-center gap-1.5 text-xs font-medium">
                  <WifiIcon className="size-3.5" /> On your network
                </p>
                {!data.networkEnabled ? (
                  <p className="text-[11px] text-muted-foreground">
                    Off. Previews answer only this computer. To open them on a phone on the same Wi-Fi, set{" "}
                    <code>PIXE_PREVIEW_HOST=0.0.0.0</code> in <code>.env</code> and restart Pixe - every running
                    preview is then reachable from your network, shared or not.
                  </p>
                ) : (
                  <>
                    {data.network.length ? (
                      data.network.map((url) => <CopyRow key={url} url={url} />)
                    ) : (
                      <p className="text-[11px] text-muted-foreground">This computer is not on a local network.</p>
                    )}
                    <p className="text-[11px] text-muted-foreground">
                      A phone or laptop on the same Wi-Fi can open this while the preview runs - it already can,
                      whether or not you share it (PIXE_PREVIEW_HOST is set).
                    </p>
                  </>
                )}
              </div>

              <div className="space-y-1.5 border-t pt-3">
                <p className="flex items-center gap-1.5 text-xs font-medium">
                  <GlobeIcon className="size-3.5" /> Anyone with the link
                </p>
                {data.publicLink ? (
                  <>
                    <CopyRow url={data.publicLink.url} />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 w-full text-xs"
                      disabled={stopPublic.isPending}
                      onClick={() => stopPublic.mutate({ projectId })}
                    >
                      Stop sharing publicly
                    </Button>
                  </>
                ) : data.publicAvailable ? (
                  <Button
                    size="sm"
                    className="h-7 w-full text-xs"
                    disabled={startPublic.isPending}
                    onClick={() => setConfirmPublic(true)}
                  >
                    {startPublic.isPending ? (
                      <>
                        <Loader2Icon className="size-3.5 animate-spin" /> Opening a link…
                      </>
                    ) : (
                      "Create a public link"
                    )}
                  </Button>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    Needs Cloudflare&apos;s free <code>cloudflared</code> (no account). Install it, then reopen
                    this: <code className="rounded bg-muted px-1">winget install --id Cloudflare.cloudflared</code>
                  </p>
                )}
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>

      <AlertDialog open={confirmPublic} onOpenChange={setConfirmPublic}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Put this site on the public internet?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone who has the link can open it - and use its forms, sign-in and any data its backend
              holds - for as long as Pixe is running or until you stop sharing. The link is not secret once
              you send it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => startPublic.mutate({ projectId })}>Create link</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
