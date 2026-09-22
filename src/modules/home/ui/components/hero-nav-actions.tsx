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
                  className="ghost-btn sm"
                  aria-label="Model settings"
                >
                  <span>Settings</span>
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
