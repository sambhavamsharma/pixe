"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckIcon, ImageIcon, LogOutIcon, PencilIcon, Trash2Icon, UserPlusIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTRPC } from "@/trpc/client";

import { ProfileAvatar, shrinkImage, type ProfileView } from "./profile-avatar";

const SWATCHES = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6"];

/**
 * Leaving a profile changes whose projects every query returns, so the app
 * starts over rather than showing one profile's cached data under another.
 */
const restart = (to = "/") => window.location.assign(to);

/** The account menu in local mode: your avatar, switch, edit, add, sign out. */
export function ProfileMenu({ showName }: { showName?: boolean }) {
  const trpc = useTRPC();
  const { data: current } = useQuery(trpc.profiles.current.queryOptions());
  const [open, setOpen] = useState(false);
  const { data: profiles } = useQuery({ ...trpc.profiles.list.queryOptions(), enabled: open });
  const [editing, setEditing] = useState(false);

  const choose = useMutation(trpc.profiles.choose.mutationOptions({ onSuccess: () => restart(), onError: (e) => toast.error(e.message) }));
  const signOut = useMutation(trpc.profiles.signOut.mutationOptions({ onSuccess: () => restart("/profiles") }));

  const me = current?.profile;
  if (!me) return <span aria-hidden="true" className="inline-block size-8 shrink-0 rounded-full bg-muted/40" />;

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Account: ${me.name}`}
            className="inline-flex shrink-0 items-center gap-2 rounded-full outline-none ring-offset-2 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ProfileAvatar profile={me} />
            {showName && <span className="text-sm font-medium">{me.name}</span>}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="flex items-center gap-3 py-2 font-normal">
            <ProfileAvatar profile={me} className="size-10" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{me.name}</p>
              <p className="text-xs text-muted-foreground">Profile on this computer</p>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setEditing(true)} className="gap-2">
            <PencilIcon className="size-4" /> Edit profile
          </DropdownMenuItem>

          {(profiles?.length ?? 0) > 1 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Switch to</DropdownMenuLabel>
              {profiles!
                .filter((p) => p.id !== me.id)
                .map((p) => (
                  <DropdownMenuItem key={p.id} onSelect={() => choose.mutate({ id: p.id })} className="gap-2">
                    <ProfileAvatar profile={p} className="size-6 text-[10px]" />
                    <span className="truncate">{p.name}</span>
                  </DropdownMenuItem>
                ))}
            </>
          )}

          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => restart("/profiles?new=1")} className="gap-2">
            <UserPlusIcon className="size-4" /> Add profile
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => signOut.mutate()} className="gap-2">
            <LogOutIcon className="size-4" /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <EditProfileDialog
        profile={me}
        canDelete={Boolean(current && "canDelete" in current && current.canDelete)}
        projectCount={current && "projectCount" in current ? (current.projectCount ?? 0) : 0}
        open={editing}
        onOpenChange={setEditing}
      />
    </>
  );
}

function EditProfileDialog({
  profile,
  canDelete,
  projectCount,
  open,
  onOpenChange,
}: {
  profile: ProfileView;
  canDelete: boolean;
  projectCount: number;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const trpc = useTRPC();
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const remove = useMutation(
    trpc.profiles.remove.mutationOptions({
      onSuccess: () => restart("/profiles"),
      onError: (e) => toast.error(e.message),
    }),
  );
  const [name, setName] = useState(profile.name);
  const [color, setColor] = useState(profile.color);
  const [avatar, setAvatar] = useState<string | null>(profile.avatar);
  const file = useRef<HTMLInputElement>(null);

  const save = useMutation(
    trpc.profiles.update.mutationOptions({
      onSuccess: () => restart(window.location.pathname),
      onError: (e) => toast.error(e.message),
    }),
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setName(profile.name);
          setColor(profile.color);
          setAvatar(profile.avatar);
          setDeleting(false);
          setConfirmName("");
        }
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Edit profile</DialogTitle>
          <DialogDescription>Shown in the account menu. Stays on this computer.</DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-4">
          <ProfileAvatar profile={{ name: name || profile.name, color, avatar }} className="size-16 text-lg" />
          <div className="flex flex-col gap-1.5">
            <Button size="sm" variant="outline" className="h-8" onClick={() => file.current?.click()}>
              <ImageIcon className="size-3.5" /> {avatar ? "Change picture" : "Add a picture"}
            </Button>
            {avatar && (
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAvatar(null)}>
                Remove picture
              </Button>
            )}
          </div>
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
        </div>

        <div className="space-y-1">
          <Label htmlFor="profile-name" className="text-xs">
            Name
          </Label>
          <Input id="profile-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </div>

        {!avatar && (
          <div className="space-y-1">
            <Label className="text-xs">Colour</Label>
            <div className="flex gap-2">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Colour ${c}`}
                  onClick={() => setColor(c)}
                  className="flex size-7 items-center justify-center rounded-full"
                  style={{ background: c }}
                >
                  {color === c && <CheckIcon className="size-4 text-white" />}
                </button>
              ))}
            </div>
          </div>
        )}

        {canDelete && (
          <div className="space-y-2 rounded-md border border-destructive/30 p-3">
            {!deleting ? (
              <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-destructive hover:text-destructive" onClick={() => setDeleting(true)}>
                <Trash2Icon className="size-3.5" /> Delete profile
              </Button>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  This deletes {profile.name}
                  {projectCount ? ` and its ${projectCount} project${projectCount === 1 ? "" : "s"}` : ""}, its settings and
                  its saved keys. It cannot be undone. Type <span className="font-medium text-foreground">{profile.name}</span> to
                  confirm.
                </p>
                <Input aria-label="Profile name to confirm" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" className="h-8" onClick={() => setDeleting(false)}>
                    Keep it
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-8"
                    disabled={confirmName.trim() !== profile.name || remove.isPending}
                    onClick={() => remove.mutate({ confirmName })}
                  >
                    {remove.isPending ? "Deleting…" : "Delete for good"}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!name.trim() || save.isPending} onClick={() => save.mutate({ name: name.trim(), color, avatar })}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
