import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { PrintButton, PrintHeader } from "@/components/print-parts";
import { requireTenant } from "@/lib/auth/session";
import { UserError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { PRINT_LIMIT, getPaymentsReceived, loadReceivedFilter } from "@/modules/payments-received/queries";
import { REPORT_TITLE, receivedQuery } from "@/modules/payments-received/rules";
import { can } from "@/modules/tenant/rules";
import { ReportTableView } from "../../../(app)/reports/_parts/report-table";

export const metadata: Metadata = { title: REPORT_TITLE };

// The payments received on the company's letterhead, for the printer or for saving as a PDF.
export default function PrintPaymentsReceivedPage({ searchParams }: PageProps<"/print/payments-received">) {
  return (
    <main className="mx-auto w-full max-w-[1123px] flex-1 bg-white p-10 max-sm:p-5 print:max-w-none print:p-0">
      <Suspense fallback={<PageLoading />}>
        <PrintPaymentsReceived searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function PrintPaymentsReceived({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  if (!session.modules.collections || !can(session.role, "receipt.read")) notFound();
  const filter = await loadReceivedFilter(session, await searchParams);
  const { table } = await getPaymentsReceived(session, filter, PRINT_LIMIT).catch((error: unknown) => {
    if (error instanceof UserError) notFound();
    throw error;
  });
  return (
    <>
      <div className="mb-8 flex items-center justify-between gap-4 print:hidden">
        <Link href={`/receipts/received?${receivedQuery(filter)}`} className="text-sm font-semibold text-primary hover:underline">
          Back to the report
        </Link>
        <PrintButton />
      </div>
      <PrintHeader companyName={session.tenantName} productName={session.branding.productName} logoUrl={session.branding.logoUrl} />
      <h1 className="mt-6 text-xl font-bold">{table.title}</h1>
      <p className="mb-4 text-sm text-muted-foreground" data-testid="report-period">
        {table.period}
      </p>
      <ReportTableView table={table} />
      <p className="mt-6 text-xs text-muted-foreground">Printed {formatDateTime(new Date())}</p>
    </>
  );
}
