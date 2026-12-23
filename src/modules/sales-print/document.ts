import "server-only";
import { getPdfLetterhead, type PrintSession } from "@/modules/letterhead/queries";
import type { Letterhead } from "@/modules/letterhead/rules";
import type { TenantContext } from "@/modules/tenant/rules";
import { renderSalesPdf, type SalesPdfProps } from "./pdf";
import { getPrintableDocument, type PrintableDocument } from "./queries";
import { pdfFileName } from "./rules";
import { printView, viewForPdf } from "./view";

/** The sales tax number is printed on a document that charges sales tax, and on no other. */
export const letterheadOf = (letterhead: Letterhead, document: PrintableDocument["document"]): Letterhead => (document.taxed ? letterhead : { ...letterhead, strn: null });

/**
 * What a sales document's PDF is drawn from, in the company's template: give it to
 * renderSalesPdf(), or to SalesDocumentPages inside a PDF of several documents. Null when this
 * member may not see the document, or it has no number yet.
 */
export async function getSalesPdfProps(session: TenantContext & PrintSession, id: string): Promise<SalesPdfProps | null> {
  const [printable, { letterhead, settings, pictures }] = await Promise.all([getPrintableDocument(session, id), getPdfLetterhead(session)]);
  if (!printable) return null;
  const view = viewForPdf(printView(printable, settings), printable.document.lines.map((line) => line.itemCode));
  return { view, letterhead: letterheadOf(letterhead, printable.document), pictures, printedAt: new Date() };
}

/** A sales document as a PDF file, for the download and for an email. */
export async function salesPdfFile(session: TenantContext & PrintSession, id: string): Promise<{ filename: string; bytes: Uint8Array } | null> {
  const props = await getSalesPdfProps(session, id);
  return props ? { filename: pdfFileName(props.view.number), bytes: await renderSalesPdf(props) } : null;
}
