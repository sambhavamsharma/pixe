"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangleIcon, XIcon } from "lucide-react";

import { useIsSignedIn } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";

/**
 * "Your OpenRouter key was rejected - fix it in Settings", on every page,
 * before anyone starts a build that cannot run (src/lib/key-health.ts).
 * Re-checked every few minutes and when the window regains focus, so fixing
 * the key in another tab clears it. Hidden for the session when dismissed;
 * a run still refuses with the same reason.
 */
export function KeyHealthBanner() {
  const trpc = useTRPC();
  const isSignedIn = useIsSignedIn();
  const pathname = usePathname();
  const [dismissed, setDismissed] = useState<string | null>(null);

  const { data } = useQuery({
    ...trpc.settings.keyHealth.queryOptions({ force: false }),
    enabled: isSignedIn,
    retry: false,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
  });

  if (!data || (data.status !== "rejected" && data.status !== "no-key" && data.status !== "unreachable")) return null;
  if (dismissed === data.message) return null;

  const severe = data.status !== "unreachable";
  return (
    // A card in the notification column (NotificationArea, src/components/job-dock.tsx).
    // A bar across the top covered the project page's tabs; one at the bottom
    // centre covered the composer.
    <div
      role="alert"
      className={cn(
        "pointer-events-auto relative flex items-start gap-2 rounded-xl p-3 pr-8 text-xs shadow-lg animate-in slide-in-from-right-4 fade-in",
        severe ? "bg-red-600 text-white" : "bg-amber-500 text-black",
      )}
    >
      <AlertTriangleIcon className="mt-0.5 size-3.5 flex-none" />
      <span className="min-w-0">
        {data.message}
        {pathname !== "/settings" && (
          <Link href="/settings" className="mt-1 block font-semibold underline underline-offset-2">
            Open Settings
          </Link>
        )}
      </span>
      <button
        type="button"
        aria-label="Hide this message"
        onClick={() => setDismissed(data.message)}
        className="absolute right-2 top-2 rounded p-0.5 hover:bg-black/15"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}
