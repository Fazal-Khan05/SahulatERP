import type { NextRequest } from "next/server";
import { getSessionUser, getTenantSession } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import { FILE_LIMIT, getPaymentsReceived, loadReceivedFilter } from "@/modules/payments-received/queries";
import { tableToCsv } from "@/modules/reports/rules";
import { can } from "@/modules/tenant/rules";
import { tableToXlsx } from "../../../reports/_parts/files";

const plain = (status: number, message: string) => new Response(message, { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });

// Downloads the payments received as a file: /receipts/received/export?view=day&format=xlsx&from=...&to=...
// The same figures the screen shows, for the same reader, built again from the member's session,
// listing up to FILE_LIMIT rows where a screen lists 500.
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  const session = user ? await getTenantSession() : null;
  if (!session || !session.modules.collections || !can(session.role, "receipt.read")) return plain(404, "Not found");
  const query = request.nextUrl.searchParams;
  const format = query.get("format");
  if (format !== "csv" && format !== "xlsx") return plain(404, "Not found");

  try {
    const filter = await loadReceivedFilter(session, Object.fromEntries(query));
    const { table } = await getPaymentsReceived(session, filter, FILE_LIMIT);
    const headers = { "Content-Disposition": `attachment; filename="payments-received-${filter.from}-to-${filter.to}.${format}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (format === "csv") return new Response(tableToCsv(table, session.tenantName), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
    const file = await tableToXlsx(table, session.tenantName);
    return new Response(new Uint8Array(file), { headers: { ...headers, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
  } catch (error) {
    if (error instanceof UserError) return plain(404, "Not found");
    logFailure("export payments received", error);
    return plain(500, "The report could not be made. Try again.");
  }
}
