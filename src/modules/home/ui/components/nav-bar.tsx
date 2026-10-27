"use client";

import Link from "next/link";
import Image from "next/image";
import { SignInButton, SignUpButton } from "@clerk/nextjs";
import { WhenSignedIn, WhenSignedOut } from "@/lib/auth-client";

import { SettingsIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { UserControl } from "@/components/user-components";
import { useScroll } from "@/hooks/use-scroll";
import { cn } from "@/lib/utils";

export const Navbar = () => {
    const isScrolled = useScroll();
    return (
        <nav 
            className={cn(
                "p-4 bg-transparent fixed top-0 left-0 right-0 z-50 transition-all duration-200 border-b border-transparent",
                isScrolled && "bg-background border-border"
            )}
        >
            <div className="max-w-5xl mx-auto w-full flex justify-between items-center">
                <Link href="/" className="flex items-center gap-2">
                    <Image src="logo.png" alt="Pixe" width={24} height={24}/>
                    <span className="font-semibold text-lg">Pixe</span>
                </Link>
                <WhenSignedOut>
                    <div className="flex gap-2">
                        <SignUpButton>  
                            <Button variant="outline" size="sm">
                                Sign up
                            </Button>
                        </SignUpButton>
                        <SignInButton>
                            <Button size="sm">
                                Sign in
                            </Button>
                        </SignInButton>
                    </div>
                </WhenSignedOut>
                <WhenSignedIn>
                    <div className="flex items-center gap-2">
                        <Hint text="Model settings" side="bottom">
                            <Button variant="ghost" size="icon" aria-label="Model settings" asChild>
                                <Link href="/settings">
                                    <SettingsIcon className="size-4" />
                                </Link>
                            </Button>
                        </Hint>
                        <UserControl showName/>
                    </div>
                </WhenSignedIn>
            </div>
        </nav>
    )
}