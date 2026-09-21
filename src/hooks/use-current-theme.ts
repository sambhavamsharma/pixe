import { useEffect, useState } from "react";
import { useTheme } from "next-themes";

/**
 * The resolved theme, but only after the component has mounted.
 *
 * next-themes cannot know the theme during SSR, so `theme`/`systemTheme` are
 * undefined on the server and populated on the client. Returning the real value
 * on the first client render would make the markup differ from the server's and
 * cause a hydration mismatch (Clerk's <UserButton> is especially sensitive,
 * since `appearance.baseTheme` changes what it renders). Returning undefined
 * until mounted keeps the first client render identical to the server's.
 */
export const useCurrentTheme = () => {
    const { theme, systemTheme } = useTheme();
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) {
        return undefined;
    }

    if (theme === "dark" || theme === "light") {
        return theme;
    }

    return systemTheme;
}
