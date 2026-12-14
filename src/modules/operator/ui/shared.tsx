import Link from "next/link";
import { ArrowLeft, RadioTower } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const panel = "rounded-2xl border border-border bg-card/75 p-5 sm:p-6";
export const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

const labels: Record<string, string> = {
  draft: "Draft", shadow: "Shadow", active: "Active", pending: "Pending review", paused: "Paused",
  suspended: "Suspended", stopped: "Stopped", underReview: "Under review", retired: "Retired",
  awaiting: "Awaiting approval", changesRequested: "Changes requested", working: "In progress", recommended: "Recommended",
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge variant="outline" className={cn("capitalize", status === "active" || status === "verified" ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" :
    status === "shadow" || status === "awaiting" || status === "pending" ? "border-primary/30 bg-primary/10 text-primary" :
      status === "stopped" || status === "escalated" ? "border-red-500/25 bg-red-500/10 text-red-300" : "text-muted-foreground")}>
    {labels[status] ?? status}
  </Badge>;
}

export function OperatorShell({ children, root = false }: { children: ReactNode; root?: boolean }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-8">
          <Link href="/" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden /> Pixie home
          </Link>
          <Link href="/operators" aria-current={root ? "page" : undefined} className="inline-flex items-center gap-2 text-sm font-medium hover:text-primary">
            <RadioTower className="size-4 text-primary" aria-hidden /> Operators
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 pt-8 pb-36 sm:px-8 sm:pt-12">{children}</main>
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="my-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-foreground">{children}</p>;
}

export function labeledDate(date: Date | string, zone?: string) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(date));
}

export function money(paise: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}

export function Field({ label, children, description }: { label: string; children: ReactNode; description?: string }) {
  return <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
    {label}
    {children}
    {description && <span className="text-xs font-normal text-muted-foreground">{description}</span>}
  </label>;
}
