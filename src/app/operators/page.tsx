import type { Metadata } from "next";
import { OperatorWorkspace } from "@/modules/operator/ui/workspace";

export const metadata: Metadata = { title: "Operators | Pixie" };

export default function OperatorsPage() {
  return <OperatorWorkspace />;
}
