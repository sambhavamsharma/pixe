"use client";

// Live preview of a generated site (website mode). Repository mode shows a
// diff instead - see change-view.tsx.
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DownloadIcon,
  ExternalLinkIcon,
  Loader2Icon,
  MonitorIcon,
  RefreshCcwIcon,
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
import { gateSummary, PublishMenu } from "./publish-menu";
import { usePreviewEditor } from "./preview-editor";
import { ShareMenu } from "@/modules/share/ui/share-menu";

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
  /**
   * The project's preview server is being started. A project opened after a
   * while has no server running, and a cold start compiles the whole site -
   * measured at 65 s for one app. The frame used to point at the dead address
   * all that time and show plain white, which reads as "this project has no
   * preview", so people left before it arrived.
   */
  starting?: boolean;
  /** Why there is nothing to show, once starting has finished without a server. */
  unavailable?: string | null;
}

/**
 * The home page screenshot from the latest verification, if one was taken -
 * shown while the live preview starts, so the site appears at once.
 */
function lastScreenshot(report: { checks?: { id: string; evidence?: { kind: string; text: string }[] }[] } | null | undefined): string | null {
  const check = report?.checks?.find((c) => c.id === "screenshot:/");
  return check?.evidence?.find((e) => e.kind === "screenshot")?.text ?? null;
}

/** Seconds since `since`, ticking once a second while `active`. */
function useElapsed(active: boolean): number {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      setStartedAt(null);
      return;
    }
    setStartedAt(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;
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

export function PreviewView({ projectId, sandboxUrl, canDownload, routes, starting = false, unavailable = null }: Props) {
  const [copied, setCopied] = useState(false);
  const [fragmentKey, setFragmentKey] = useState(0);
  const [device, setDevice] = useState<DeviceId>("desktop");
  const [route, setRoute] = useState("/");
  // Set when the server refused a download until the user accepts its verification state.
  const [downloadGate, setDownloadGate] = useState<{ message: string; gate: GateState } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  const trpc = useTRPC();
  /*
   * While a build or its full checks are running, nothing leaves: the result
   * that decides it is minutes away. Polled, so the buttons unlock by
   * themselves when the checks finish.
   */
  const { data: quality } = useQuery({
    ...trpc.quality.latest.queryOptions({ projectId }),
    refetchInterval: (query) => (query.state.data?.active ? 3000 : 20_000),
  });
  const checking = Boolean(quality?.gate.checking);
  const snapshot = lastScreenshot(quality?.report);
  const elapsed = useElapsed(starting);
  const lockedReason = checking ? "Checks are still running - this unlocks when they finish" : undefined;

  const reload = useCallback(() => setFragmentKey((prev) => prev + 1), []);
  const editor = usePreviewEditor({ projectId, frame, reload });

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
        // Nothing to accept while the checks run; just say when it will be ready.
        if (body.gate?.checking) {
          toast.info(body.error);
          return;
        }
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
  const onRefresh = reload;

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

        {editor.toolbar}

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

        <Hint text={lockedReason ?? "Download the code"} side="bottom" align="start">
          <Button
            size="sm"
            variant="outline"
            disabled={!canDownload || downloading || checking}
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

        <PublishMenu projectId={projectId} disabled={!canDownload || checking} disabledReason={lockedReason} />

        <ShareMenu projectId={projectId} />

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
          "relative min-h-0 flex-1",
          active.width !== null && "flex justify-center overflow-auto bg-background p-4",
        )}
      >
        {editor.overlay}
        {starting || unavailable ? (
          <PreviewPlaceholder
            snapshotUrl={snapshot ? `/api/quality/${snapshot}` : null}
            starting={starting}
            elapsed={elapsed}
            unavailable={unavailable}
          />
        ) : (
          <iframe
            ref={frame}
            onLoad={editor.onFrameLoad}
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
        )}
      </div>
    </div>
  );
}

/**
 * What the preview shows while it cannot show the site itself.
 *
 * The last verified screenshot when there is one, so the site appears at once
 * and the wait reads as loading rather than as nothing; the elapsed time is
 * the real time since the start began, not an animation standing in for it.
 */
function PreviewPlaceholder({
  snapshotUrl,
  starting,
  elapsed,
  unavailable,
}: {
  snapshotUrl: string | null;
  starting: boolean;
  elapsed: number;
  unavailable: string | null;
}) {
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-muted/40">
      {snapshotUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={snapshotUrl}
          alt="The site as it looked at its last check"
          className="absolute inset-0 h-full w-full object-cover object-top opacity-40 blur-[1px]"
        />
      )}
      <div className="relative mx-4 max-w-sm rounded-lg border bg-background/95 px-4 py-3 text-center shadow-sm backdrop-blur">
        {starting ? (
          <>
            <div className="flex items-center justify-center gap-2 text-sm font-medium">
              <Loader2Icon className="size-4 animate-spin" />
              Starting the preview
              <span className="tabular-nums text-muted-foreground">{elapsed}s</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {elapsed < 20
                ? "This project's server was stopped, so it is compiling again."
                : "A first start compiles the whole site and can take a minute or more."}
              {snapshotUrl ? " Behind this is how it looked at its last check." : ""}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-medium">No preview right now</p>
            <p className="mt-1 text-xs text-muted-foreground">{unavailable}</p>
          </>
        )}
      </div>
    </div>
  );
}
