"use client";

// Live preview of a generated site (website mode). Repository mode shows a
// diff instead - see change-view.tsx.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ExternalLinkIcon,
  MonitorIcon,
  RefreshCcwIcon,
  SmartphoneIcon,
  TabletIcon,
} from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";

interface Props {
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

export function PreviewView({ sandboxUrl }: Props) {
  const [copied, setCopied] = useState(false);
  const [fragmentKey, setFragmentKey] = useState(0);
  const [device, setDevice] = useState<DeviceId>("desktop");

  const onRefresh = () => {
    setFragmentKey((prev) => prev + 1);
  };

  const handleCopy = () => {
    if (!sandboxUrl) return;
    navigator.clipboard.writeText(sandboxUrl);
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

        <Hint text="Open in a new tab" side="bottom" align="start">
          <Button
            size="sm"
            disabled={!sandboxUrl}
            variant="outline"
            onClick={() => {
              if (!sandboxUrl) return;
              window.open(sandboxUrl, "_blank");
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
          src={sandboxUrl ?? ""}
        />
      </div>
    </div>
  );
}
