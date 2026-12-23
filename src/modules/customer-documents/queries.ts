import "server-only";
import { withTenant } from "@/db";
import { UserError } from "@/lib/errors";
import type { ObjectStore } from "@/lib/storage";
import { isWalkInCustomer } from "@/modules/counter-sales/queries";
import { getDeliveryReceipt, getReceiptPhoto } from "@/modules/delivery-receipts/queries";
import { getPdfLetterhead, type PrintSession } from "@/modules/letterhead/queries";
import { getCustomerStatement } from "@/modules/recovery/queries";
import { seesWholeBalance } from "@/modules/recovery/rules";
import { getSalesPdfProps } from "@/modules/sales-print/document";
import { pdfFileName } from "@/modules/sales-print/rules";
import { getSalesDocument, type SalesDocument } from "@/modules/sales/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { renderFullPdf } from "./pdf";
import { fullPdfName, type FullPdfChoice } from "./rules";

/** A signed-in member, with what their company has switched on. */
export type DocumentsSession = TenantContext & PrintSession & { modules: { collections: boolean } };

/**
 * Whether this member may put the customer's ledger beside an invoice: as for the previous
 * balance, not someone whose role does not see what customers owe, nor one limited to some
 * branches, nor for a walk-in buyer, whose ledger is every counter sale's. And only while the
 * company has Collections on, where a customer's statement lives.
 */
export async function mayAddLedger(session: DocumentsSession, customerId: string): Promise<boolean> {
  if (!session.modules.collections || !seesWholeBalance(session)) return false;
  return !(await withTenant(session.userId, session.tenantId, (tx) => isWalkInCustomer(tx, session.tenantId, customerId)));
}

export const hasFullPdf = (document: Pick<SalesDocument, "kind" | "status" | "number">): boolean => document.kind === "invoice" && document.status === "submitted" && document.number !== null;

/**
 * The one PDF of a posted invoice: the parts asked for that this member may see and that exist.
 * Null when the invoice is not theirs to see or is not posted. A part that was asked for and is
 * not theirs, or was never uploaded, is left out; a photo that is there and cannot be fetched
 * stops the PDF, so that nobody sends one believing the receipt is in it.
 */
export async function fullPdfFile(session: DocumentsSession, store: () => Promise<Pick<ObjectStore, "get">>, invoiceId: string, choice: FullPdfChoice): Promise<{ filename: string; bytes: Uint8Array } | null> {
  const document = await getSalesDocument(session, invoiceId);
  if (!document || !hasFullPdf(document) || document.number === null) return null;
  const { parts, period } = choice;
  const withLedger = parts.has("ledger") && (await mayAddLedger(session, document.customerId));
  const [invoice, ledger, kept, { letterhead, pictures }] = await Promise.all([
    parts.has("invoice") ? getSalesPdfProps(session, invoiceId) : null,
    withLedger ? getCustomerStatement(session, document.customerId, period) : null,
    parts.has("receipt") ? getDeliveryReceipt(session, document) : null,
    getPdfLetterhead(session),
  ]);
  const photo = kept?.receipt ? await getReceiptPhoto(session, kept.receipt.id) : null;
  if (kept?.receipt && !photo) throw new UserError("The signed receipt was changed just now. Try again.");
  if (!invoice && !ledger && !photo) throw new UserError("There is nothing to put in the PDF. Choose at least one part.");
  const printedAt = new Date();
  const bytes = await renderFullPdf({
    title: `${document.number} ${document.customerName}`,
    letterhead,
    invoice,
    ledger: ledger ? { data: ledger, letterhead, pictures, printedAt } : null,
    receipt:
      photo && kept
        ? {
            photo: { bytes: await (await store()).get(photo.storageKey), contentType: photo.contentType },
            of: `${kept.keeper.kind === "delivery" ? "Delivery note" : "Invoice"} ${kept.keeper.number ?? ""}`.trim(),
            customer: document.customerName,
            letterhead,
            pictures,
            printedAt,
          }
        : null,
  });
  return { filename: fullPdfName(pdfFileName(document.number)), bytes };
}
