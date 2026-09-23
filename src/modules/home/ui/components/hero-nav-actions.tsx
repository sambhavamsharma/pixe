"use client";

import { useEffect, useState } from "react";
import {
  SignedIn,
  SignedOut,
  SignInButton,
  SignUpButton,
} from "@clerk/nextjs";

import { UserControl } from "@/components/user-components";
import { SettingsDialog } from "@/modules/settings/ui/settings-dialog";

/**
 * Top-right of the landing hero.
 *
 * Signed out you get the two auth buttons; signed in they are replaced by the
 * controls you actually need once you are working - model settings and the
 * account menu. Styling comes from the hero's own CSS rather than the design
 * system, so the buttons sit at the measured nav size.
 *
 * Auth-dependent markup is held back until after mount. The landing page has no
 * dynamic data, so Next prerenders it, and that render happens without the
 * request's session cookie: Clerk resolves neither branch and the server emits
 * an empty wrapper. The client then has a session and renders the signed-in
 * controls, which React sees as a hydration mismatch and throws on. Rendering
 * nothing on the first client pass makes the two agree, and the buttons appear
 * a frame later.
 */
export const HeroNavActions = () => {
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  return (
    <div className="nav-actions">
      {/*
        * Reserves the row's height either way, so the nav does not resize when
        * the buttons arrive.
        */}
      {!mounted && <span className="nav-actions-hold" aria-hidden="true" />}

      {mounted && (
        <>
          <SignedOut>
            <SignUpButton>
              <button type="button" className="ghost-btn">
                <span>Sign up</span>
              </button>
            </SignUpButton>
            <SignInButton>
              <button type="button" className="cta">
                <span>Sign in</span>
              </button>
            </SignInButton>
          </SignedOut>

          <SignedIn>
            <SettingsDialog
              trigger={
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Model settings"
                  title="Model settings"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                  </svg>
                </button>
              }
            />
            <UserControl />
          </SignedIn>
        </>
      )}
    </div>
  );
};
