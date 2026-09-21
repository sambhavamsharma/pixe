"use client";

import Image from "next/image";
import Link from "next/link";
import { dark } from "@clerk/themes";
import { PricingTable } from "@clerk/nextjs";
import { ErrorBoundary } from "react-error-boundary";

import { Button } from "@/components/ui/button";
import { useCurrentTheme } from "@/hooks/use-current-theme";

// Clerk's <PricingTable/> throws when billing is not enabled on the Clerk
// instance (which is always the case in keyless / local development). Rather
// than crashing the whole page, fall back to a plain notice.
const BillingDisabled = () => (
    <div className="rounded-lg border p-6 text-center space-y-3">
        <p className="text-sm text-muted-foreground">
            Billing isn&apos;t enabled on this instance, so there are no plans to
            show. This build runs locally with your own model provider, so
            there&apos;s nothing to buy.
        </p>
        <Button asChild size="sm" variant="outline">
            <Link href="/">Back to Pixe</Link>
        </Button>
    </div>
);

const Page = () => {
    const currentTheme = useCurrentTheme();

    return (
        <div className="flex flex-col max-w-3xl mx-auto w-full">
            <section className="space-y-6 pt-[16vh] 2xl:pt-48">
                <div className="flex flex-col items-center">
                    <Image
                        src="/logo.svg"
                        alt="Pixe"
                        width={50}
                        height={50}
                        className="hidden md:block"
                    />
                    <h1 className="text-xl md:text-3xl font-bold text-center">Pricing</h1>
                    <p className="text-muted-foreground text-center text-sm md:text-base">
                        Choose the plan for your needs
                    </p>
                </div>
                <ErrorBoundary fallback={<BillingDisabled />}>
                    <PricingTable
                        appearance={{
                            baseTheme: currentTheme === "dark" ? dark : undefined,
                            elements: {
                                pricingTableCard: "border! | shadow-none! rounded-lg!"
                            }
                        }}
                    />
                </ErrorBoundary>
            </section>
        </div>
    )
}

export default Page;
