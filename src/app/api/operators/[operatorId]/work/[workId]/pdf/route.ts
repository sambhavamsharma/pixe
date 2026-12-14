import { currentUserId } from "@/lib/auth";
import { launchBrowser } from "@/lib/browser";
import { getWorkReceipt } from "@/modules/operator/server/receipt";
import { receiptPdfFooter, renderReceiptPdfHtml } from "@/modules/operator/server/receipt-pdf";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ operatorId: string; workId: string }> }) {
  const ownerId = await currentUserId();
  if (!ownerId) return new Response("Not signed in.", { status: 401 });
  const { operatorId, workId } = await params;
  const receipt = await getWorkReceipt(ownerId, operatorId, workId);
  if (!receipt) return new Response("Work receipt not found.", { status: 404 });

  const html = await renderReceiptPdfHtml(receipt, request.url, operatorId, workId);
  const browser = await launchBrowser();
  if (!browser) return new Response("A Chromium browser is required to create the PDF.", { status: 503 });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(html, { waitUntil: "load" });
    const bytes = await page.pdf({ printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: receiptPdfFooter });
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="pixie-work-report.pdf"', "Cache-Control": "private, no-store",
    } });
  } finally {
    await browser.close();
  }
}
