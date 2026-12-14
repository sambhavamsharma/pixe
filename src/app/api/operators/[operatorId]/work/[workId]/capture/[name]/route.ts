import { currentUserId } from "@/lib/auth";
import { QUALITY_ARTIFACT_NAME, readQualityScreenshot } from "@/lib/quality-artifacts";
import { workCaptureAllowed } from "@/modules/operator/server/receipt";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ operatorId: string; workId: string; name: string }> }) {
  const ownerId = await currentUserId();
  if (!ownerId) return new Response("Not signed in.", { status: 401 });
  const { operatorId, workId, name } = await params;
  if (!QUALITY_ARTIFACT_NAME.test(name) || !await workCaptureAllowed(ownerId, operatorId, workId, name)) return new Response("Capture not found.", { status: 404 });
  const bytes = await readQualityScreenshot(name).catch(() => null);
  if (!bytes) return new Response("Capture not found.", { status: 404 });
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/png", "Cache-Control": "private, no-store" } });
}
