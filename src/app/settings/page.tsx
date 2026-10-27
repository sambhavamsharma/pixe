"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";

import { SettingsView } from "@/modules/settings/ui/settings-view";

/**
 * Settings, as its own page.
 *
 * Used to be a dialog hung off the gear icon everywhere - the landing hero,
 * the project header, the sidebar. A floating panel is fine for a couple of
 * fields; this one grew to a provider picker, a key pool, a GitHub token and
 * three model slots, and kept getting opened from inside another modal-ish
 * surface (the project view's own panels). A real page gives it room and a
 * URL, rather than a box stacked on top of whatever was already on screen.
 */
const SettingsPage = () => {
  const router = useRouter();

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-4">
          <button
            type="button"
            onClick={() => router.back()}
            aria-label="Back"
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ArrowLeftIcon className="size-4" />
          </button>
          <Link href="/" className="flex items-center gap-2">
            <Image src="/logo.png" alt="" width={20} height={20} />
          </Link>
          <h1 className="text-base font-semibold">Settings</h1>
          <Link href="/status" className="ml-auto text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            System status
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-8">
        <SettingsView />
      </main>
    </div>
  );
};

export default SettingsPage;
