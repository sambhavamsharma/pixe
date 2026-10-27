"use client";

// Live preview of a generated site (website mode). Repository mode shows a
// diff instead - see change-view.tsx.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DownloadIcon,
  ExternalLinkIcon,
  Loader2Icon,
  MonitorIcon,
  RefreshCcwIcon,
  RocketIcon,
  SmartphoneIcon,
  TabletIcon,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { Hint } from "@/components/ui/hint";
import { useTRPC } from "@/trpc/client";
import type { SiteRoute } from "@/lib/routes";
import type { GateState } from "@/lib/export-gate";
import { cn } from "@/lib/utils";

/** What the server said about exporting this build, in words for the dialog. */
function gateSummary(gate: GateState): string {
  const counts = gate.summary
    ? `${gate.summary.passed} checks passed, ${gate.summary.failed} failed, ${gate.summary.errored} could not run.`
    : "";
  if (gate.outcome === "unverified") return "This build has never been verified.";
  if (gate.stale) return `The project changed after it was last verified. ${counts}`;
  if (gate.requires === "warnings") return `It passed every required check, with warnings. ${counts}`;
  return `It has known blocking problems or checks that could not run. ${counts}`;
}

interface Props {
  projectId: string;
  /** Whether there is any generated code yet to put in a download. */
  canDownload: boolean;
  /**
   * The pages this site serves, so the preview can reach more than "/".
   * Generated sites are multi-page; without this the other pages existed but
   * were only reachable by opening the sandbox in a separate tab.
   */
  routes: SiteRoute[];
  /**
   * Where the sandbox is served. Taken from the finished fragment normally, or
   * from the run in progress so the preview is live while files are written.
   */
  sandboxUrl: string | null;
}

/**
 * Viewport presets for the preview frame.
 *
 * Widths are the common device widths a generated page is worth checking
 * against; height is left to the panel, since what matters is where the CSS
 * breakpoints land rather than an exact device.
 */
const DEVICES = [
  { id: "desktop", label: "Desktop", icon: MonitorIcon, width: null },
  { id: "tablet", label: "Tablet", icon: TabletIcon, width: 768 },
  { id: "phone", label: "Phone", icon: SmartphoneIcon, width: 390 },
] as const;

type DeviceId = (typeof DEVICES)[number]["id"];

export function PreviewView({ projectId, sandboxUrl, canDownload, routes }: Props) {
  const [copied, setCopied] = useState(false);
  const [fragmentKey, setFragmentKey] = useState(0);
  const [device, setDevice] = useState<DeviceId>("desktop");
  const [route, setRoute] = useState("/");
  // Deploying publishes the site to the public internet, so it is never one
  // click - the dialog says what is about to happen and where it goes.
  const [confirmDeploy, setConfirmDeploy] = useState(false);
  // Set when the server refused a download until the user accepts its verification state.
  const [downloadGate, setDownloadGate] = useState<{ message: string; gate: GateState } | null>(null);
  const [downloading, setDownloading] = useState(false);

  const trpc = useTRPC();
  // The verification state the deploy dialog shows - and the acknowledgement it sends.
  const { data: quality } = useQuery({
    ...trpc.quality.latest.queryOptions({ projectId }),
    enabled: confirmDeploy,
  });
  const deployGate = quality?.gate ?? null;

  /*
   * The download is fetched rather than linked, so a 409 from the server's
   * verification gate can be shown and answered instead of saving an error
   * page as a .zip.
   */
  const download = async (accept?: string) => {
    setDownloading(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/download${accept ? `?accept=${accept}` : ""}`);
      if (res.status === 409) {
        const body = (await res.json()) as { error: string; gate: GateState };
        setDownloadGate({ message: body.error, gate: body.gate });
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: `Download failed (${res.status})` }));
        toast.error(body.error ?? `Download failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "project.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("The download could not be started.");
    } finally {
      setDownloading(false);
    }
  };
  const deploy = useMutation(
    trpc.projects.deploy.mutationOptions({
      onSuccess: (result) => {
        toast.success("Deployed", {
          description: "Vercel is building it now.",
          action: { label: "Open", onClick: () => window.open(result.url, "_blank") },
          duration: 10_000,
        });
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const onRefresh = () => {
    setFragmentKey((prev) => prev + 1);
  };

  /*
   * The page currently shown. A rebuild can remove the route that was
   * selected, so it falls back to "/" rather than leaving the frame on a URL
   * that now 404s.
   */
  const currentRoute = routes.some((r) => r.path === route) ? route : "/";
  const previewSrc = sandboxUrl ? `${sandboxUrl.replace(/\/$/, "")}${currentRoute === "/" ? "" : currentRoute}` : "";

  const handleCopy = () => {
    if (!sandboxUrl) return;
    navigator.clipboard.writeText(previewSrc);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const active = DEVICES.find((d) => d.id === device) ?? DEVICES[0];

  return (
    <div className="flex flex-col w-full h-full">
      <div className="p-2 border-b bg-sidebar flex items-center gap-x-2">
        <Hint text="Refresh" side="bottom" align="start">
          <Button size="sm" variant="outline" onClick={onRefresh}>
            <RefreshCcwIcon />
          </Button>
        </Hint>

        <Hint text="Click to copy" side="bottom">
          <Button
            size="sm"
            variant="outline"
            onClick={handleCopy}
            disabled={!sandboxUrl || copied}
            className="flex-1 justify-start text-start font-normal"
          >
            <span className="truncate">{sandboxUrl}</span>
          </Button>
        </Hint>

        <div className="flex items-center gap-0.5 rounded-lg border p-0.5">
          {DEVICES.map(({ id, label, icon: Icon }) => (
            <Hint key={id} text={label} side="bottom">
              <button
                type="button"
                aria-label={label}
                aria-pressed={device === id}
                onClick={() => setDevice(id)}
                className={cn(
                  "inline-flex size-7 items-center justify-center rounded-md transition-colors",
                  device === id
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-4" />
              </button>
            </Hint>
          ))}
        </div>

        {routes.length > 1 && (
          <Select value={currentRoute} onValueChange={setRoute}>
            <SelectTrigger size="sm" className="h-8 w-[150px] text-xs" aria-label="Page">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {routes.map((r) => (
                <SelectItem key={r.path} value={r.path} className="text-xs">
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Hint text="Download the code" side="bottom" align="start">
          <Button
            size="sm"
            variant="outline"
            disabled={!canDownload || downloading}
            onClick={() => download()}
            aria-label="Download the code"
          >
            {downloading ? <Loader2Icon className="animate-spin" /> : <DownloadIcon />}
          </Button>
        </Hint>

        <AlertDialog open={Boolean(downloadGate)} onOpenChange={(open) => !open && setDownloadGate(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {downloadGate?.gate.requires === "warnings" ? "Download with warnings?" : "Download an unverified build?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {downloadGate ? `${downloadGate.message} ${gateSummary(downloadGate.gate)}` : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {downloadGate && downloadGate.gate.blocking.length > 0 && (
              <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-xs text-muted-foreground">
                {downloadGate.gate.blocking.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const requires = downloadGate?.gate.requires;
                  setDownloadGate(null);
                  void download(requires === "warnings" ? "warnings" : "blocking");
                }}
              >
                {downloadGate?.gate.requires === "warnings" ? "Accept warnings and download" : "Download with known problems"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Hint text="Deploy to Vercel" side="bottom" align="start">
          <Button
            size="sm"
            variant="outline"
            disabled={!canDownload || deploy.isPending}
            onClick={() => setConfirmDeploy(true)}
            aria-label="Deploy to Vercel"
          >
            {deploy.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <RocketIcon />
            )}
          </Button>
        </Hint>

        <AlertDialog open={confirmDeploy} onOpenChange={setConfirmDeploy}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Deploy this site?</AlertDialogTitle>
              <AlertDialogDescription>
                This uploads the code to your own Vercel account and publishes
                it at a public URL that anyone with the link can open. You can
                delete it again from your Vercel dashboard.
                {deployGate && deployGate.requires !== "none" ? ` ${gateSummary(deployGate)}` : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={!deployGate}
                onClick={() => deploy.mutate({ projectId, acknowledge: deployGate?.requires ?? "none" })}
              >
                {!deployGate
                  ? "Checking…"
                  : deployGate.requires === "none"
                    ? "Deploy"
                    : deployGate.requires === "warnings"
                      ? "Accept warnings and deploy"
                      : "Deploy with known problems"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Hint text="Open in a new tab" side="bottom" align="start">
          <Button
            size="sm"
            disabled={!sandboxUrl}
            variant="outline"
            onClick={() => {
              if (!previewSrc) return;
              window.open(previewSrc, "_blank");
            }}
          >
            <ExternalLinkIcon />
          </Button>
        </Hint>
      </div>

      {/*
        * At a device width the frame is centred on a darker backdrop rather
        * than stretched, so the page is actually laid out at that width - which
        * is the point of the preset.
        */}
      <div
        className={cn(
          "min-h-0 flex-1",
          active.width !== null && "flex justify-center overflow-auto bg-background p-4",
        )}
      >
        <iframe
          key={fragmentKey}
          className={cn(
            "h-full border-0 bg-white",
            active.width === null
              ? "w-full"
              : "w-full rounded-lg shadow-lg ring-1 ring-border",
          )}
          style={active.width === null ? undefined : { maxWidth: active.width }}
          sandbox="allow-forms allow-scripts allow-same-origin"
          title={`Project preview (${active.label.toLowerCase()})`}
          src={previewSrc}
        />
      </div>
    </div>
  );
}
