import type { NextRequest } from "next/server";
import { getSessionUser, getTenantSession } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import { getProductSummary, listProductSales } from "@/modules/product-summary/queries";
import { buyersTable, periodsTable, productsTable } from "@/modules/product-summary/rules";
import { tableToCsv, type ReportTable } from "@/modules/reports/rules";
import { tableToXlsx } from "../../../reports/_parts/files";
import { loadProductAsked } from "../_parts/load";

const plain = (status: number, message: string) => new Response(message, { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });

// Downloads part of the product summary as a file: the list of all products (part=products), or
// one product's sales by day, month or year (part=sold) or its buyers (part=buyers).
// The same figures the screen shows, for the same reader, and every row of them.
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  const session = user ? await getTenantSession() : null;
  if (!session || !session.modules.sales) return plain(404, "Not found");
  const query = request.nextUrl.searchParams;
  const part = query.get("part");
  const format = query.get("format");
  if ((part !== "products" && part !== "sold" && part !== "buyers") || (format !== "csv" && format !== "xlsx")) return plain(404, "Not found");

  try {
    const asked = await loadProductAsked(session, Object.fromEntries(query));
    let table: ReportTable;
    let name: string;
    if (part === "products") {
      if (!asked.list) return plain(404, "Not found");
      const { rows } = await listProductSales(session, asked.list, asked.dates, null);
      table = productsTable(rows, false, asked.dates, "file");
      name = `product-summary-${asked.dates.today}`;
    } else {
      const summary = asked.product ? await getProductSummary(session, asked.product, asked.dates.yearStart, part === "buyers" ? null : 1) : null;
      if (!summary) return plain(404, "Not found");
      table = part === "sold" ? periodsTable(summary, "file") : buyersTable(summary, "file");
      // A code may hold anything; a file's name holds only what every computer allows.
      const code = summary.product.code.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product";
      name = `product-summary-${code}-${part === "sold" ? summary.filter.by : summary.filter.view}-${summary.filter.from}-to-${summary.filter.to}`;
    }
    const headers = { "Content-Disposition": `attachment; filename="${name}.${format}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (format === "csv") return new Response(tableToCsv(table, session.tenantName), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
    const file = await tableToXlsx(table, session.tenantName);
    return new Response(new Uint8Array(file), { headers: { ...headers, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
  } catch (error) {
    if (error instanceof UserError) return plain(404, "Not found");
    logFailure("export product summary", error);
    return plain(500, "The report could not be made. Try again.");
  }
}
