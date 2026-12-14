"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { SignInButton, SignUpButton } from "@clerk/nextjs";
import { RadioTower } from "lucide-react";
import { WhenSignedIn, WhenSignedOut } from "@/lib/auth-client";

import { UserControl } from "@/components/user-components";
import { setLandingTheme, useLandingTheme } from "../landing-theme";
import { HistoryButton } from "./history-button";

/**
 * Light or dark for this page (src/modules/home/ui/landing-theme.ts). Both
 * icons are rendered and the page's CSS shows the right one, so the button is
 * correct from the first paint, before React has read the saved choice.
 */
const ThemeToggle = () => {
  const theme = useLandingTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-btn theme-toggle"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => setLandingTheme(next)}
    >
      <svg className="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
      </svg>
      <svg className="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    </button>
  );
};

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
          {/* Signed in or not: it is about how the page looks. */}
          <ThemeToggle />
          <WhenSignedOut>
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
          </WhenSignedOut>

          <WhenSignedIn>
            <Link href="/operators" className="icon-btn" aria-label="Operators" title="Operators">
              <RadioTower aria-hidden />
            </Link>
            <HistoryButton />
            <Link
              href="/settings"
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
            </Link>
            <UserControl />
          </WhenSignedIn>
        </>
      )}
    </div>
  );
};
