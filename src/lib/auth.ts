import { auth as clerkAuth } from "@clerk/nextjs/server";

/**
 * Who is asking - from Clerk, or, in local single-user mode, always the owner.
 *
 * Clerk's keyless development instance, which Pixe used with no keys set,
 * bounced every full page load of a project between localhost and Clerk's
 * sign-in page ("Refreshing the session token resulted in an infinite
 * redirect loop"), and it kept automated browser tests out entirely. Pixe runs
 * on one person's machine, so local mode does without a sign-in: every request
 * is that person. The middleware only lets it answer requests made to this
 * machine itself (src/middleware.ts), never one from the network.
 *
 *   NEXT_PUBLIC_PIXE_AUTH=local       turn it on (read by the browser too)
 *   PIXE_LOCAL_USER_ID=user_...       whose projects these are - set it to the
 *                                     Clerk id that owns existing projects to
 *                                     keep them; otherwise "local-user"
 */
/*
 * Local single-user mode is the default: a fresh clone runs with no accounts to
 * set up. NEXT_PUBLIC_PIXE_AUTH=clerk switches to Clerk sign-in. Forgetting it
 * on a server fails closed - local mode answers only requests to localhost.
 */
export const LOCAL_AUTH = process.env.NEXT_PUBLIC_PIXE_AUTH !== "clerk";

export const localUserId = () => process.env.PIXE_LOCAL_USER_ID?.trim() || "local-user";

export async function currentUserId(): Promise<string | null> {
  // The chosen local profile (src/lib/local-profiles.ts); null after "Sign out".
  if (LOCAL_AUTH) {
    const { currentProfile } = await import("@/lib/local-profiles");
    return (await currentProfile())?.userId ?? null;
  }
  const { userId } = await clerkAuth();
  return userId;
}
