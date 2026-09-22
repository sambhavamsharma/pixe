"use client";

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
 * system, so the buttons sit on the video at the measured nav size.
 */
export const HeroNavActions = () => {
  return (
    <div className="nav-actions">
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
            <button type="button" className="ghost-btn sm" aria-label="Model settings">
              <span>Settings</span>
            </button>
          }
        />
        <span className="avatar">
          <UserControl />
        </span>
      </SignedIn>
    </div>
  );
};
