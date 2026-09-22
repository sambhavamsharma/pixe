import { useEffect, useState } from "react";

/**
 * Tracks a CSS media query from JS.
 *
 * Needed where a breakpoint has to change the component tree rather than just
 * its styles: a resizable panel that is merely hidden with CSS still takes part
 * in the group's size calculations, so the sidebar has to not be rendered at
 * all on narrow screens.
 *
 * Starts false and corrects after mount, since matchMedia does not exist during
 * SSR and guessing would cause a hydration mismatch.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);

    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}
