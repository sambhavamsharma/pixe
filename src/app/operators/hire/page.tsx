import type { Metadata } from "next";
import { HireOperator } from "@/modules/operator/ui/hire";

export const metadata: Metadata = { title: "Hire an Operator | Pixie" };

export default async function HirePage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const { edit } = await searchParams;
  return <HireOperator editId={edit} />;
}
