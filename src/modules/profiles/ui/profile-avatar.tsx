"use client";

import { cn } from "@/lib/utils";

export interface ProfileView {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
}

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("") || "?";

/** A profile's picture, or its initials on its colour. */
export function ProfileAvatar({ profile, className }: { profile: Pick<ProfileView, "name" | "color" | "avatar">; className?: string }) {
  if (profile.avatar) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={profile.avatar} alt="" className={cn("size-8 shrink-0 rounded-full object-cover", className)} />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-8 shrink-0 select-none items-center justify-center rounded-full text-xs font-semibold text-white", className)}
      style={{ background: profile.color }}
    >
      {initials(profile.name)}
    </span>
  );
}

/**
 * A picked image, cropped to a square and shrunk to 128 px, as a JPEG data
 * URL - small enough to keep in the database and to send with every page.
 * Done here, in the browser, so a 12 MB photo never leaves the machine as-is.
 */
export function shrinkImage(file: File, size = 128): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      reject(new Error("Choose a PNG, JPEG, WebP or GIF image."));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.86));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That image could not be read."));
    };
    img.src = url;
  });
}
