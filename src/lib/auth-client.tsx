"use client";

import type { ReactNode } from "react";
import { SignedIn, SignedOut, useAuth, useClerk } from "@clerk/nextjs";

/**
 * Sign-in state for components, in either mode - Clerk, or local single-user
 * mode (src/lib/auth.ts), where there is no ClerkProvider and everyone is the
 * signed-in owner. The mode is fixed when the app is built, so the hooks below
 * branch on a constant and are always called in the same order.
 */
// Local single-user mode unless Clerk is asked for by name (see src/lib/auth.ts).
export const LOCAL_AUTH = process.env.NEXT_PUBLIC_PIXE_AUTH !== "clerk";

export function useIsSignedIn(): boolean {
  if (LOCAL_AUTH) return true;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- LOCAL_AUTH is a build-time constant
  return Boolean(useAuth().isSignedIn);
}

/** Opens Clerk's sign-in, or does nothing when there is nothing to sign in to. */
export function useOpenSignIn(): () => void {
  if (LOCAL_AUTH) return () => {};
  // eslint-disable-next-line react-hooks/rules-of-hooks -- LOCAL_AUTH is a build-time constant
  const clerk = useClerk();
  return () => clerk.openSignIn();
}

export function WhenSignedIn({ children }: { children: ReactNode }) {
  return LOCAL_AUTH ? <>{children}</> : <SignedIn>{children}</SignedIn>;
}

export function WhenSignedOut({ children }: { children: ReactNode }) {
  return LOCAL_AUTH ? null : <SignedOut>{children}</SignedOut>;
}
