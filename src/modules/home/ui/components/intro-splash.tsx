"use client";

import { useEffect, useState } from "react";
import PixelFlowField from "@/components/ui/pixel-flow-field";

/**
 * The wordmark that plays when the landing page loads.
 *
 * Every load, not once per browser. It was gated on localStorage first, which
 * meant almost nobody ever saw it - including the person who asked for it,
 * since a refresh is the natural way to look at something again.
 *
 * Deliberately cheap to skip: click, press a key, or wait; whichever comes
 * first ends it. It never blocks a project page, only the landing page.
 */

/** Long enough for the field to gather into the word, short enough to forgive. */
const HOLD_MS = 2600;
const FADE_MS = 520;

export const IntroSplash = () => {
  /*
   * Starts as "unknown" rather than "playing", so the server renders nothing.
   *
   * This page is prerendered. Emitting the overlay on the server would put a
   * full-screen black layer into the HTML, where it would be visible before
   * React attached and could not be dismissed until it did. It is mounted on
   * the client instead, which is also what keeps the markup identical on both
   * sides - this page has a history of hydration mismatches.
   */
  const [phase, setPhase] = useState<"unknown" | "playing" | "leaving" | "done">(
    "unknown",
  );

  useEffect(() => {
    setPhase("playing");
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
