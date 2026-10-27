"use client";

import { useSyncExternalStore } from "react";

/**
 * Light or dark for the landing page.
 *
 * The rest of Pixe is dark already; the landing hero was light by design, on
 * a near-white shader. This lets it go dark too. The choice is kept in this
 * browser and lives as `data-landing-theme` on <html>, which the page's own
 * boot script sets before first paint (src/app/page.tsx), so a dark choice
 * never flashes white on load. The page's CSS reads the attribute; the WebGL
 * backdrop (hero-shaders.tsx) reads this hook.
 */

export type LandingTheme = "light" | "dark";

export const LANDING_THEME_KEY = "pixe:landing-theme";
const ATTR = "data-landing-theme";
const EVENT = "pixe:landing-theme";

function read(): LandingTheme {
  return document.documentElement.getAttribute(ATTR) === "dark" ? "dark" : "light";
}

export function setLandingTheme(theme: LandingTheme) {
  document.documentElement.setAttribute(ATTR, theme);
  try {
    localStorage.setItem(LANDING_THEME_KEY, theme);
  } catch {
    // Private mode: the switch still works for this visit.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

/** The server renders light; the boot script has already applied the real choice by the time this reads it. */
export function useLandingTheme(): LandingTheme {
  return useSyncExternalStore(subscribe, read, () => "light");
}
