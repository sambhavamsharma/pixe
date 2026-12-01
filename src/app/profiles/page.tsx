"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ImageIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProfileAvatar, shrinkImage } from "@/modules/profiles/ui/profile-avatar";
import { useTRPC } from "@/trpc/client";

/**
 * "Who's using Pixe?" - where Sign out lands, and where a profile is added.
 *
 * Local mode only (src/lib/local-profiles.ts). Choosing a profile reloads the
 * app rather than navigating within it, so nothing cached for one profile can
 * show under another.
 */
export default function ProfilesPage() {
  const trpc = useTRPC();
  const { data: profiles, error } = useQuery(trpc.profiles.list.queryOptions());
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  // Arriving from "Add profile" in the menu opens the form at once.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("new")) setAdding(true);
  }, []);

  const choose = useMutation(trpc.profiles.choose.mutationOptions({ onSuccess: () => window.location.assign("/"), onError: (e) => toast.error(e.message) }));
  const create = useMutation(trpc.profiles.create.mutationOptions({ onSuccess: () => window.location.assign("/"), onError: (e) => toast.error(e.message) }));

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-sm text-muted-foreground">
        Profiles are only used when Pixe runs in local mode.
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-10 bg-background p-6">
      <h1 className="text-2xl font-medium tracking-tight">Who&apos;s using Pixe?</h1>

      <div className="flex max-w-3xl flex-wrap justify-center gap-6">
        {(profiles ?? []).map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={choose.isPending}
            onClick={() => choose.mutate({ id: p.id })}
            className="group flex w-28 flex-col items-center gap-2 rounded-xl p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ProfileAvatar profile={p} className="size-20 text-2xl ring-2 ring-transparent transition group-hover:ring-foreground/40" />
            <span className="max-w-full truncate text-sm text-muted-foreground group-hover:text-foreground">{p.name}</span>
          </button>
        ))}
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="group flex w-28 flex-col items-center gap-2 rounded-xl p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-20 items-center justify-center rounded-full border-2 border-dashed text-muted-foreground transition group-hover:border-foreground/40 group-hover:text-foreground">
              <PlusIcon className="size-7" />
            </span>
            <span className="text-sm text-muted-foreground">Add profile</span>
          </button>
        )}
      </div>

      {adding && (
        <form
          className="flex w-full max-w-sm flex-col items-center gap-4 rounded-xl border p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate({ name: name.trim(), avatar });
          }}
        >
          <ProfileAvatar profile={{ name: name || "?", color: "#6366f1", avatar }} className="size-16 text-lg" />
          <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => file.current?.click()}>
            <ImageIcon className="size-3.5" /> {avatar ? "Change picture" : "Add a picture (optional)"}
          </Button>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try {
                setAvatar(await shrinkImage(f));
              } catch (err) {
                toast.error((err as Error).message);
              }
            }}
          />
          <Input autoFocus placeholder="Name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          <div className="flex w-full gap-2">
            <Button type="button" variant="ghost" className="flex-1" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" className="flex-1" disabled={!name.trim() || create.isPending}>
              {create.isPending ? "Creating…" : "Create and open"}
            </Button>
          </div>
          <p className="text-center text-xs text-muted-foreground">
            Each profile has its own projects, settings and keys. Anyone at this computer can switch between them.
          </p>
        </form>
      )}
    </main>
  );
}
