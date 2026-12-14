import type { Metadata } from "next";
import { OperatorView } from "@/modules/operator/ui/detail";

export const metadata: Metadata = { title: "Operator workspace | Pixie" };

export default async function OperatorPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; item?: string }>;
}) {
  const [{ id }, { tab, item }] = await Promise.all([params, searchParams]);
  return <OperatorView id={id} tab={tab} item={item} />;
}
