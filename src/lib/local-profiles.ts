import { cookies } from "next/headers";

import prisma from "@/lib/db";

/**
 * Profiles in local mode - Pixe's answer to "sign out" and "switch account"
 * when there is no account service.
 *
 * Local mode (src/lib/auth.ts) used to have exactly one user and no account
 * menu at all: a grey "Local" badge where the avatar should be, nothing to
 * sign out of, no way for two people sharing a computer to keep their
 * projects apart. Now each profile is its own user - its own projects,
 * settings and keys - chosen like a browser profile.
 *
 * The chosen profile rides in a cookie. No cookie means the first profile,
 * so a single-person setup behaves exactly as before and nobody is ever
 * asked to pick before they have made a second profile.
 *
 * Not a security boundary, and not presented as one: anyone at this computer
 * can switch to any profile. Local mode already refuses requests from any
 * other machine (src/middleware.ts); profiles separate work, they do not
 * lock it.
 */

export const PROFILE_COOKIE = "pixe_profile";
/** The cookie's value after "Sign out": no profile until one is chosen. */
export const SIGNED_OUT = "signed-out";

const COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6"];

const defaultUserId = () => process.env.PIXE_LOCAL_USER_ID?.trim() || "local-user";

/**
 * The first profile, made on first use. It owns PIXE_LOCAL_USER_ID, which is
 * the id every project made before profiles existed belongs to.
 */
export async function ensureDefaultProfile() {
  const userId = defaultUserId();
  return prisma.localProfile.upsert({
    where: { userId },
    update: {},
    create: { userId, name: "You", color: COLORS[0] },
  });
}

/** The profile this request is for, or null when signed out. */
export async function currentProfile() {
  let value: string | undefined;
  try {
    value = (await cookies()).get(PROFILE_COOKIE)?.value;
  } catch {
    // Outside a request (the worker): there is no "current" profile.
    return null;
  }
  if (value === SIGNED_OUT) return null;
  if (!value) return ensureDefaultProfile();
  // A cookie naming a profile that is gone is a signed-out visitor, not the owner.
  return prisma.localProfile.findUnique({ where: { id: value } });
}

export async function listProfiles() {
  await ensureDefaultProfile();
  return prisma.localProfile.findMany({ orderBy: [{ lastUsedAt: "desc" }] });
}

export async function chooseProfile(id: string) {
  const profile = await prisma.localProfile.update({ where: { id }, data: { lastUsedAt: new Date() } });
  (await cookies()).set(PROFILE_COOKIE, profile.id, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return profile;
}

export async function signOutProfile() {
  (await cookies()).set(PROFILE_COOKIE, SIGNED_OUT, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 });
}

/**
 * The first profile cannot be deleted: it owns PIXE_LOCAL_USER_ID, and it would
 * only be made again, empty, the next time someone opened Pixe.
 */
export function isDefaultProfile(p: { userId: string }): boolean {
  return p.userId === defaultUserId();
}

/**
 * A profile and everything it owns: its projects (their messages, versions and
 * checks cascade), their activity logs, its saved components, its settings -
 * stored keys included - and what it has learned. Project folders on disk are
 * left, as deleting a single project leaves them.
 */
export async function deleteProfileAndData(p: { id: string; userId: string }) {
  if (isDefaultProfile(p)) throw new Error("The first profile cannot be deleted.");
  const projects = await prisma.project.findMany({ where: { userId: p.userId }, select: { id: true } });
  const ids = projects.map((x) => x.id);
  await prisma.$transaction([
    prisma.activityEvent.deleteMany({ where: { projectId: { in: ids } } }),
    prisma.project.deleteMany({ where: { userId: p.userId } }),
    prisma.savedComponent.deleteMany({ where: { userId: p.userId } }),
    prisma.lesson.deleteMany({ where: { userId: p.userId } }),
    prisma.settings.deleteMany({ where: { userId: p.userId } }),
    prisma.localProfile.delete({ where: { id: p.id } }),
  ]);
  return { projects: ids.length };
}

export function newProfileUserId(): string {
  return `local-${crypto.randomUUID()}`;
}

export function pickColor(existing: number): string {
  return COLORS[existing % COLORS.length];
}

/**
 * Only a small image, inline. Resized to 128 px in the browser before it is
 * sent; anything else - a URL, an SVG that could carry script, something
 * large - is refused.
 */
export function validAvatar(value: string | null | undefined): boolean {
  if (value == null) return true;
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= 200_000;
}
