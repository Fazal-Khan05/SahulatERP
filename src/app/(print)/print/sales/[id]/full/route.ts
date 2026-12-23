import type { NextRequest } from "next/server";
import { getSessionUser, getTenantSession } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { objectStore } from "@/lib/storage";
import { fullPdfFile } from "@/modules/customer-documents/queries";
import { readFullPdfChoice } from "@/modules/customer-documents/rules";

const plain = (text: string, status: number) => new Response(text, { status, headers: { "Cache-Control": "no-store" } });

// One PDF for a customer: the invoice, their ledger and the signed delivery receipt, made fresh.
// ?part=invoice&part=ledger&part=receipt&from=&to= : each part may be left out. An invoice this
// member may not see is simply not found.
export async function GET(request: NextRequest, { params }: RouteContext<"/print/sales/[id]/full">) {
  const { id } = await params;
  const user = await getSessionUser();
  const session = user ? await getTenantSession() : null;
  if (!session || !session.modules.sales) return plain("Not found", 404);

  try {
    const file = await fullPdfFile(session, objectStore, id, readFullPdfChoice(request.nextUrl.searchParams, todayIso(new Date())));
    if (!file) return plain("Not found", 404);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(file.bytes.byteLength),
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof UserError) return plain(error.message, 400);
    logFailure("full customer pdf", error);
    return plain("The PDF could not be made. Try again, or leave the signed delivery receipt out.", 500);
  }
}
