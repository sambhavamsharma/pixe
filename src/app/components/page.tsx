"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";

import { ComponentGallery } from "@/modules/components/ui/component-gallery";

/**
 * The saved-component gallery, as its own page.
 *
 * Same shape as /settings: a real URL and room to breathe, rather than
 * another panel stacked inside the project view.
 */
const ComponentsPage = () => {
  const router = useRouter();

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-4">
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
          <div>
            <h1 className="text-base font-semibold">Saved components</h1>
            <p className="text-xs text-muted-foreground">
              Kept from builds that finished cleanly, and offered to later ones.
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-8">
        <ComponentGallery />
      </main>
    </div>
  );
};

export default ComponentsPage;
