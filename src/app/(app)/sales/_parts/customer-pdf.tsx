import { ActionForm } from "@/components/action-form";
import { Card } from "@/components/page-parts";
import type { TenantSession } from "@/lib/auth/session";
import { formatDateTime, todayIso } from "@/lib/format";
import { hasFullPdf, mayAddLedger } from "@/modules/customer-documents/queries";
import { getDeliveryReceipt } from "@/modules/delivery-receipts/queries";
import { PHOTO_LONGER_SIDE, PHOTO_TYPES } from "@/modules/delivery-receipts/rules";
import { FILE_MAX_BYTES, formatBytes } from "@/modules/files/rules";
import { getLedgerPeriods } from "@/modules/recovery/queries";
import type { SalesDocument } from "@/modules/sales/queries";
import { FullPdfForm } from "./full-pdf-form";
import { keepReceiptAction, removeReceiptAction } from "./receipt-actions";
import { ReceiptPhotoForm } from "./receipt-photo-form";

/**
 * On a posted delivery note or invoice: the photo of the receipt the customer signed. It is kept
 * once, with the delivery note (or with the invoice, where the goods left on it), and both show
 * it. On an invoice, also the one PDF of everything for the customer.
 */
export async function CustomerPdf({ session, document }: { session: TenantSession; document: SalesDocument }) {
  const kept = await getDeliveryReceipt(session, document);
  const full = hasFullPdf(document);
  const periods = full && (await mayAddLedger(session, document.customerId)) ? await getLedgerPeriods(session, todayIso(new Date())) : null;
  return (
    <>
      {kept && (kept.receipt || kept.manages) ? (
        <Card title="Signed delivery receipt">
          {kept.keeper.id !== document.id ? (
            <p className="mb-3 text-sm text-muted-foreground">Kept with delivery note {kept.keeper.number}.</p>
          ) : null}
          {kept.receipt ? (
            <div className="mb-4 flex flex-wrap items-start gap-4">
              <a href={`/sales/receipts/${kept.receipt.id}`} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border">
                {/* eslint-disable-next-line @next/next/no-img-element -- served per session, not a static asset */}
                <img src={`/sales/receipts/${kept.receipt.id}`} alt="The signed delivery receipt" data-testid="receipt-photo" className="h-48 w-auto max-w-full object-contain" />
              </a>
              <div className="flex flex-col gap-3 text-sm">
                <p className="text-muted-foreground">
                  Kept {formatDateTime(kept.receipt.keptAt)}, {formatBytes(kept.receipt.sizeBytes)}. Tap it to see it whole.
                </p>
                {kept.manages ? (
                  <details>
                    <summary className="cursor-pointer text-muted-foreground underline underline-offset-4">Remove this photo</summary>
                    <div className="mt-3">
                      <ActionForm action={removeReceiptAction.bind(null, kept.keeper.id, kept.receipt.id)} submitLabel="Remove photo" compact />
                    </div>
                  </details>
                ) : null}
              </div>
            </div>
          ) : null}
          {kept.manages ? <ReceiptPhotoForm action={keepReceiptAction.bind(null, kept.keeper.id)} replaces={kept.receipt !== null} accept={PHOTO_TYPES.join(",")} longerSide={PHOTO_LONGER_SIDE} maxBytes={FILE_MAX_BYTES} /> : null}
        </Card>
      ) : null}
      {full ? (
        <Card title="One PDF for the customer">
          <p className="mb-3 text-sm text-muted-foreground">Everything to send, in one file. Untick what you do not want in it.</p>
          <FullPdfForm key={periods?.[1].to} invoiceId={document.id} periods={periods} hasReceipt={Boolean(kept?.receipt)} />
        </Card>
      ) : null}
    </>
  );
}
