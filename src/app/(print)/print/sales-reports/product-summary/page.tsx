import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { PrintButton, PrintHeader } from "@/components/print-parts";
import { requireTenant } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { getProductSummary, listProductSales } from "@/modules/product-summary/queries";
import { barsOf, buyersTable, periodsTable, productsTable } from "@/modules/product-summary/rules";
import { SALES_REPORT_PERMISSION } from "@/modules/sales-reports/rules";
import { can } from "@/modules/tenant/rules";
import { ReportTableView } from "../../../../(app)/reports/_parts/report-table";
import { NetChart } from "../../../../(app)/sales-reports/product-summary/_parts/chart";
import { loadProductAsked } from "../../../../(app)/sales-reports/product-summary/_parts/load";

export const metadata: Metadata = { title: "Product summary" };

// The product summary on the company's letterhead, for the printer or for saving as a PDF.
export default function PrintProductSummaryPage({ searchParams }: PageProps<"/print/sales-reports/product-summary">) {
  return (
    <main className="mx-auto w-full max-w-[1123px] flex-1 bg-white p-10 max-sm:p-5 print:max-w-none print:p-0">
      <Suspense fallback={<PageLoading />}>
        <PrintProductSummary searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function PrintProductSummary({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  if (!session.modules.sales || !can(session.role, SALES_REPORT_PERMISSION)) notFound();
  const asked = await loadProductAsked(session, await searchParams);
  const summary = asked.product ? await getProductSummary(session, asked.product, asked.dates.yearStart, null) : null;
  if (asked.product && !summary) notFound();
  const listed = asked.list ? await listProductSales(session, asked.list, asked.dates, null) : null;
  const first = summary ? periodsTable(summary, "page") : productsTable(listed?.rows ?? [], false, asked.dates, "page");
  const bars = summary ? barsOf(summary) : null;
  const bought = summary ? buyersTable(summary, "page") : null;
  return (
    <>
      <div className="mb-8 flex items-center justify-between gap-4 print:hidden">
        <Link href={`/sales-reports/product-summary?${asked.query()}`} className="text-sm font-semibold text-primary hover:underline">
          Back to the report
        </Link>
        <PrintButton />
      </div>
      <PrintHeader companyName={session.tenantName} productName={session.branding.productName} logoUrl={session.branding.logoUrl} />
      <h1 className="mt-6 text-xl font-bold">{first.title}</h1>
      <p className="mb-4 text-sm text-muted-foreground" data-testid="report-period">
        {first.period}
      </p>
      {summary && bars ? <NetChart bars={bars} unit={summary.product.unit} title={`Net quantity sold (${summary.product.unit})`} /> : null}
      <ReportTableView table={first} />
      {bought ? (
        <>
          <h2 className="mt-8 mb-3 text-lg font-bold">{bought.title}</h2>
          <ReportTableView table={bought} />
        </>
      ) : null}
      <p className="mt-6 text-xs text-muted-foreground">Printed {formatDateTime(new Date())}</p>
    </>
  );
}
