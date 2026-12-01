import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { TRPCReactProvider } from "@/trpc/client";
import { Toaster } from "@/components/ui/sonner";
import { JobDock, NotificationArea } from "@/components/job-dock";
import { KeyHealthBanner } from "@/components/key-health-banner";
import { ThemeProvider } from "next-themes";
import { ClerkProvider } from "@clerk/nextjs";
import { dark } from "@clerk/themes";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Pixe",
  description:
    "Describe it and Pixe builds it - a website, a change on your repo, or just an answer.",
};

/**
 * Clerk around the app - or nothing, in local single-user mode, where there is
 * no sign-in at all (src/lib/auth.ts).
 */
function AuthProvider({ children }: { children: React.ReactNode }) {
  if (process.env.NEXT_PUBLIC_PIXE_AUTH !== "clerk") return <>{children}</>;
  return (
    <ClerkProvider
      appearance={{
        baseTheme: dark,
        variables: {
          // Matches --primary, so Clerk's dialogs do not arrive purple in an
          // otherwise neutral app.
          colorPrimary: "#F49D70",
        },
      }}
    >
      {children}
    </ClerkProvider>
  );
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <AuthProvider>
      <TRPCReactProvider>
        <html lang="en" suppressHydrationWarning>
          <body
            className={`${geistSans.variable} ${geistMono.variable} antialiased`}
          >
            {/* The landing hero is dark by construction, so following the OS
                into light mode only made the two disagree. */}
            <ThemeProvider
            attribute="class"
            defaultTheme="dark"
            forcedTheme="dark"
            disableTransitionOnChange
          >
            <Toaster />
             {children}
            {/* A rejected key, said on every page before a build finds out;
                then running and minimised jobs, which follow the user across pages. */}
            <NotificationArea>
              <KeyHealthBanner />
              <JobDock />
            </NotificationArea>
            </ThemeProvider>
          </body>
        </html>
      </TRPCReactProvider>
    </AuthProvider>
  );
}
