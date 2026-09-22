"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Rotating placeholder prompts, typed and rubbed out again.
 *
 * Kept per mode rather than one shared pool: the placeholder is the clearest
 * signal of what a mode actually does, and a website prompt sitting in the chat
 * box teaches the wrong thing.
 */
export const PROMPTS: Record<"chat" | "website" | "repo", readonly string[]> = {
  chat: [
    "Ask me anything...",
    "Explain how database indexes actually work",
    "Why is my build 40 seconds slower than yesterday?",
    "Talk me through SQLite or Postgres for a side project",
    "What would break if I deleted this migration?",
    "Rubber-duck a race condition with me",
    "Review this function and be harsh about it",
  ],
  website: [
    "Build a faculty profile page for a CS professor",
    "A landing page for a campus coffee cart, dark and warm",
    "A dashboard that tracks everything I'm reading",
    "A portfolio that doesn't look like a template",
    "Build a fintech tracker with bank-level privacy",
    "A recipe site where the timer actually works",
    "Something a hiring manager would remember",
  ],
  repo: [
    "Find the bug that makes login hang on refresh",
    "Add tests for the parts nobody tested",
    "Delete the dead code and tell me what you removed",
    "Upgrade this repo to React 19 and fix the fallout",
    "Rename this module everywhere, including the docs",
    "Why does CI pass locally and fail on main?",
    "Fix the N+1 query in the feed and commit it",
  ],
};

const TYPE_MS = 45;
const DELETE_MS = 22;
const HOLD_FULL_MS = 2000;
const HOLD_EMPTY_MS = 380;

/**
 * Types each phrase out, holds it, then backspaces to the next one.
 *
 * Returns the phrase to show. When motion is reduced or the effect is disabled
 * it returns the first phrase whole, so the field is never left half-written.
 */
export function useTypewriter(
  phrases: readonly string[],
  enabled: boolean,
): string {
  const [text, setText] = useState(phrases[0] ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!enabled || reduced || phrases.length === 0) {
      setText(phrases[0] ?? "");
      return;
    }

    // Local to this effect, so switching mode restarts cleanly from the top.
    let phrase = 0;
    let chars = 0;
    let deleting = false;
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      const current = phrases[phrase];

      if (!deleting) {
        chars += 1;
        setText(current.slice(0, chars));
        if (chars === current.length) {
          deleting = true;
          timer.current = setTimeout(tick, HOLD_FULL_MS);
          return;
        }
        timer.current = setTimeout(tick, TYPE_MS);
        return;
      }

      chars -= 1;
      setText(current.slice(0, chars));
      if (chars === 0) {
        deleting = false;
        phrase = (phrase + 1) % phrases.length;
        timer.current = setTimeout(tick, HOLD_EMPTY_MS);
        return;
      }
      timer.current = setTimeout(tick, DELETE_MS);
    };

    // Start from the first phrase already written, then rub it out.
    const first = phrases[0];
    chars = first.length;
    deleting = true;
    setText(first);
    timer.current = setTimeout(tick, HOLD_FULL_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer.current);
    };
  }, [phrases, enabled]);

  return text;
}
