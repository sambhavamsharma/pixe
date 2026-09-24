"use client";

import { useEffect, useState } from "react";
import PixelFlowField from "@/components/ui/pixel-flow-field";

/**
 * The wordmark that plays the first time someone opens Pixe.
 *
 * Once per browser, not once per page load: it is a welcome, and a welcome you
 * sit through on every navigation is an obstacle. The flag lives in
 * localStorage, so it plays again in a private window or after clearing site
 * data - which is also how you see it again on purpose.
 *
 * Deliberately cheap to skip. Click, press a key, or wait; whichever comes
 * first ends it.
 */

/** Bumping this replays the intro for everyone, if it is ever redesigned. */
const SEEN_KEY = "pixe.intro.seen.v1";

/** Long enough for the field to gather into the word, short enough to forgive. */
const HOLD_MS = 2600;
const FADE_MS = 520;

/*
 * Decided once per page load, not once per mount.
 *
 * React runs effects twice in development, and the first version marked the
 * intro seen as soon as it started playing - so the remount read the flag it
 * had just written and skipped straight to the page. Holding the answer at
 * module scope means a remount gets the same answer the first mount did.
 */
let seenThisLoad: boolean | null = null;

const hasSeenIntro = (): boolean => {
  if (seenThisLoad !== null) return seenThisLoad;
  try {
    seenThisLoad = window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    // Private mode or blocked storage: play it. Better an extra welcome than
    // a crash on the first thing anyone sees.
    seenThisLoad = false;
  }
  return seenThisLoad;
};

const markIntroSeen = () => {
  seenThisLoad = true;
  try {
    window.localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // It will play again next time. Harmless.
  }
};

export const IntroSplash = () => {
  /*
   * Three states, not two. "unknown" is the server render and the first client
   * pass: localStorage cannot be read while prerendering, and guessing either
   * way would either flash the splash at people who have seen it or tear the
   * hydration. Nothing renders until the answer is known.
   */
  const [phase, setPhase] = useState<"unknown" | "playing" | "leaving" | "done">(
    "unknown",
  );

  useEffect(() => {
    setPhase(hasSeenIntro() ? "done" : "playing");
  }, []);

  useEffect(() => {
    if (phase !== "playing") return;

    // The page underneath must not scroll while a full-screen layer is over it.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const leave = () => setPhase("leaving");
    const timer = window.setTimeout(leave, HOLD_MS);

    window.addEventListener("keydown", leave);
    window.addEventListener("pointerdown", leave);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", leave);
      window.removeEventListener("pointerdown", leave);
      document.body.style.overflow = previousOverflow;
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "leaving") return;
    // Marked seen only once it has actually played.
    markIntroSeen();
    const timer = window.setTimeout(() => setPhase("done"), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === "unknown" || phase === "done") return null;

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-[100] bg-[#0b0b0f] transition-opacity ease-out"
      style={{
        opacity: phase === "leaving" ? 0 : 1,
        transitionDuration: `${FADE_MS}ms`,
      }}
    >
      <PixelFlowField
        className="h-full w-full"
        text="pixe"
        shape="square"
        /*
         * A dark ramp, because this sits over the app rather than the light
         * landing surface: the field is barely-there grey, the accent is the
         * brand violet, and fully covered cells land on white so the wordmark
         * reads at a glance.
         */
        colors={[
          "oklch(0.38 0.02 300)",
          "var(--color-brand, oklch(0.72 0.2 352.53))",
          "oklch(0.98 0 0)",
        ]}
      />

      <p className="pointer-events-none absolute inset-x-0 bottom-10 text-center text-[11px] uppercase tracking-[0.2em] text-white/35">
        Describe it. Pixe builds it.
      </p>
    </div>
  );
};
