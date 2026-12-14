import { currentUserId } from "@/lib/auth";
import { getWorkReceipt } from "@/modules/operator/server/receipt";
import { comparisonEvidence } from "@/modules/operator/server/visual-diff";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ operatorId: string; workId: string }> }) {
  const ownerId = await currentUserId();
  if (!ownerId) return new Response("Not signed in.", { status: 401 });
  const { operatorId, workId } = await params;
  const query = new URL(request.url).searchParams;
  const device = query.get("device"), path = query.get("path");
  if ((device !== "desktop" && device !== "mobile") || !path) return new Response("Choose a page and device.", { status: 400 });
  const receipt = await getWorkReceipt(ownerId, operatorId, workId);
  if (!receipt) return new Response("Work receipt not found.", { status: 404 });
  const evidence = await comparisonEvidence(receipt.comparison, path, device).catch(() => null);
  return Response.json({ boxes: evidence?.boxes ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}
