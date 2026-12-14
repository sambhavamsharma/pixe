import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Download } from "lucide-react";

import { currentUserId } from "@/lib/auth";
import { getWorkReceipt } from "@/modules/operator/server/receipt";
import { RevisionComparison } from "@/modules/operator/ui/revision-comparison";
import { labeledDate, OperatorShell, panel, StatusBadge } from "@/modules/operator/ui/shared";

export const metadata = { title: "Work receipt | Pixie" };
export const dynamic = "force-dynamic";

function Section({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return <section className={panel}><h2 className="mb-3 font-semibold">{title}</h2>
    {items.length ? <ul className="list-disc space-y-2 break-words pl-4 text-sm text-muted-foreground">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
      : <p className="text-sm text-muted-foreground">{empty}</p>}
  </section>;
}

export default async function ReceiptPage({ params }: { params: Promise<{ id: string; workId: string }> }) {
  const [{ id, workId }, ownerId] = await Promise.all([params, currentUserId()]);
  if (!ownerId) notFound();
  const receipt = await getWorkReceipt(ownerId, id, workId);
  if (!receipt) notFound();
  const api = `/api/operators/${encodeURIComponent(id)}/work/${encodeURIComponent(workId)}`;
  return <OperatorShell><div className="space-y-5">
    <Link href={`/operators/${id}?tab=work&item=${encodeURIComponent(workId)}`} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> {receipt.operator.name}’s work queue</Link>
    <header className="flex flex-wrap items-end justify-between gap-4 border-b pb-5">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">Work receipt <StatusBadge status={receipt.status} /></div>
        <h1 className="break-words text-3xl font-semibold tracking-tight sm:text-4xl">{receipt.title}</h1>
        <p className="text-sm text-muted-foreground">{receipt.project.name} · {receipt.origin} · {labeledDate(receipt.updatedAt, receipt.operator.timezone)}</p>
      </div>
      <a href={`${api}/pdf`} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"><Download className="size-4" aria-hidden /> Download receipt PDF</a>
    </header>
    <section className={panel}><h2 className="mb-2 font-semibold">Original request</h2><p className="whitespace-pre-wrap break-words text-sm">{receipt.request}</p>
      {receipt.revisionNote && <p className="mt-2 break-words text-sm text-muted-foreground">{receipt.revisionNote}</p>}</section>
    <div className="grid gap-4 lg:grid-cols-3">
      <Section title="Work performed" items={receipt.changed} empty="No completed work is recorded yet." />
      <Section title="Verification" items={receipt.verified} empty="No verification is recorded." />
      <Section title="Open items" items={receipt.open} empty="No open items were recorded." />
    </div>
    {receipt.comparison && <RevisionComparison comparison={receipt.comparison} receiptApi={api} />}
    {receipt.result && <section className={panel}><h2 className="mb-2 font-semibold">Recorded result</h2><p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{receipt.result}</p></section>}
    <section className={panel}><h2 className="mb-2 font-semibold">Results and sources</h2><ul className="space-y-2">
      {receipt.links.map(({ href, label }, index) => <li key={index}><a href={href} className="inline-flex items-center gap-1 break-words text-sm text-primary underline underline-offset-4"><span>{label}</span><ArrowUpRight className="size-3.5 shrink-0" aria-hidden /></a></li>)}
    </ul></section>
    {receipt.audit.length > 0 && <details className={panel}><summary className="cursor-pointer font-semibold">Task activity</summary><ol className="mt-3 space-y-2 text-sm text-muted-foreground">
      {receipt.audit.map((entry, index) => <li key={index}>{labeledDate(entry.createdAt, receipt.operator.timezone)} · {entry.event.replaceAll("_", " ")}{entry.detail ? ` · ${entry.detail}` : ""}</li>)}
    </ol></details>}
  </div></OperatorShell>;
}
