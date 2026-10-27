"use client";

import { useEffect, useState } from "react";
import { dark } from "@clerk/themes";
import { UserButton } from "@clerk/nextjs";

import { useCurrentTheme } from "@/hooks/use-current-theme";
import { LOCAL_AUTH } from "@/lib/auth-client";

interface Props {
    showName?: boolean;
};

/**
 * Clerk's account button.
 *
 * Held back until after mount. Clerk renders <UserButton> through a host
 * renderer that produces nothing during SSR and a real <div> on the client, so
 * hydrating it directly makes React find markup that was never in the server
 * HTML and throw. useCurrentTheme already defers the *appearance* for the same
 * reason, but that is not enough on its own - the element itself is the
 * mismatch, whatever theme it is given.
 *
 * A placeholder holds the avatar's footprint so the row it sits in does not
 * resize when the real button arrives a frame later.
 */
export const UserControl = ({ showName }: Props) => {
    const currentTheme = useCurrentTheme();
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    // Local single-user mode has no account to manage (src/lib/auth.ts).
    if (LOCAL_AUTH) {
        return (
            <span
                title="Local mode - no sign-in; only this computer can open Pixe"
                className="inline-flex h-8 shrink-0 items-center rounded-md border px-2 text-[11px] text-muted-foreground"
            >
                Local
            </span>
        );
    }

    if (!mounted) {
        return (
            <span
                aria-hidden="true"
                className="inline-block size-8 shrink-0 rounded-md bg-muted/40"
            />
        );
    }

    return (
        <UserButton
            showName={showName}
            appearance={{
                elements: {
                    userButtonBox: "rounded-md!",
                    userButtonAvatarBox: "rounded-md! size-8!",
                    userButtonTrigger: "rounded-md!"
                },
                baseTheme: currentTheme === "dark" ? dark : undefined,
            }}
        />
    )
}
