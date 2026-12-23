import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { PrintButton } from "@/components/print-button";
import { buttonVariants } from "@/components/ui/button";
import { requireTenant } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { getLetterhead } from "@/modules/letterhead/queries";
import { letterheadOf } from "@/modules/sales-print/document";
import { SalesPrintSheet } from "@/modules/sales-print/html";
import { getPrintableDocument } from "@/modules/sales-print/queries";
import { printView } from "@/modules/sales-print/view";
import { RollSize } from "./roll-size";

export const metadata: Metadata = { title: "Print" };

// The numbers of the pages, where the browser can print them (Chrome and Edge do).
const PAGE_NUMBERS = `@page { size: A4; margin: 12mm 12mm 14mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 9px sans-serif; color: #555; } }`;

// A sales document in the company's template, for the printer. The PDF of the same is beside it.
export default function PrintSalesDocumentPage({ params }: PageProps<"/print/sales/[id]">) {
  return (
    <main className="mx-auto w-full max-w-[794px] flex-1 bg-white p-10 max-sm:p-5 print:max-w-none print:p-0">
      <Suspense fallback={<PageLoading />}>
        <PrintSalesDocument params={params} />
      </Suspense>
    </main>
  );
}

async function PrintSalesDocument({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireTenant();
  const { id } = await params;
  if (!session.modules.sales) notFound();
  const [printable, { letterhead, settings }] = await Promise.all([getPrintableDocument(session, id), getLetterhead(session)]);
  if (!printable) notFound();
  const view = printView(printable, settings);
  const roll = settings.template === "receipt";
  const sheet = (
    <>
      <SalesPrintSheet view={view} letterhead={letterheadOf(letterhead, printable.document)} pictures={{ logoUrl: session.branding.logoUrl, pictureUrl: settings.pictureUrl }} />
      <p className={roll ? "mx-auto mt-3 w-[272px] text-center text-[10px]" : "mt-8 text-xs text-muted-foreground"}>
        {view.title} {view.number}, printed {formatDateTime(new Date())} · {session.branding.productName}
      </p>
    </>
  );
  return (
    <>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 print:hidden">
        <Link href={`/sales/${id}`} className="text-sm font-semibold text-primary hover:underline">
          Back to {view.number}
        </Link>
        <div className="flex gap-2">
          <a href={`/print/sales/${id}/pdf`} className={buttonVariants({ variant: "outline" })} data-testid="download-pdf">
            Download PDF
          </a>
          <PrintButton />
        </div>
      </div>
      {roll ? (
        <RollSize>{sheet}</RollSize>
      ) : (
        <>
          <style>{PAGE_NUMBERS}</style>
          {sheet}
        </>
      )}
    </>
  );
}
