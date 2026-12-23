import "server-only";
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { formatDateTime } from "@/lib/format";
import { pdfText } from "@/lib/pdf-text";
import { LetterheadPdf, pictureSource } from "@/modules/letterhead/pdf";
import type { LetterheadPictures, PictureBytes } from "@/modules/letterhead/queries";
import { paletteFor, type Letterhead } from "@/modules/letterhead/rules";
import { StatementPages, type StatementPdfProps } from "@/modules/recovery/statement-pdf";
import { SalesDocumentPages, type SalesPdfProps } from "@/modules/sales-print/pdf";

// One PDF for a customer: the invoice in the company's template, their ledger, and the photo of
// the delivery receipt they signed. Each part is drawn by its own module and numbers its own pages.

export type ReceiptPageProps = { photo: PictureBytes; of: string; customer: string; letterhead: Letterhead; pictures: LetterheadPictures; printedAt: Date };

const styles = StyleSheet.create({
  page: { paddingTop: 30, paddingBottom: 44, paddingHorizontal: 32, fontSize: 9, fontFamily: "Helvetica", color: "#111" },
  // What is left of the page inside its margins: the photo takes what the letterhead leaves of it.
  sheet: { height: 841.89 - 30 - 44 - 2 },
  title: { fontSize: 15, fontFamily: "Helvetica-Bold", marginTop: 14 },
  photo: { flexGrow: 1, flexShrink: 1, flexBasis: 0, marginTop: 12 },
  footer: { position: "absolute", bottom: 18, left: 32, right: 32, fontSize: 7, color: "#555" },
});

/** The photo on a page of its own, as large as the page allows. */
function ReceiptPhotoPage({ photo, of, customer, letterhead, pictures, printedAt }: ReceiptPageProps) {
  const source = pictureSource(photo);
  return (
    <Page size="A4" style={styles.page}>
      <View style={styles.sheet} wrap={false}>
        <LetterheadPdf letterhead={letterhead} pictures={pictures} />
        <Text style={[styles.title, { color: paletteFor(letterhead.template, letterhead.accent).ink }]}>Signed delivery receipt</Text>
        <Text style={{ marginTop: 3 }}>
          {of}, {pdfText(customer, "")}
        </Text>
        <View style={styles.photo}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture has no alt text */}
          {source ? <Image src={source} style={{ width: "100%", height: "100%", objectFit: "contain", objectPosition: "50% 0%" }} /> : null}
        </View>
      </View>
      <Text style={styles.footer} fixed>
        Signed delivery receipt, {of} · printed {formatDateTime(printedAt)}
      </Text>
    </Page>
  );
}

export type FullPdfProps = { title: string; letterhead: Letterhead; invoice: SalesPdfProps | null; ledger: StatementPdfProps | null; receipt: ReceiptPageProps | null };

/** The PDF's bytes: the parts there are, in this order. */
export async function renderFullPdf({ title, letterhead, invoice, ledger, receipt }: FullPdfProps): Promise<Uint8Array> {
  const buffer = await renderToBuffer(
    <Document title={title} author={letterhead.companyName} creator={letterhead.productName} producer={letterhead.productName}>
      {invoice ? <SalesDocumentPages {...invoice} /> : null}
      {ledger ? <StatementPages {...ledger} /> : null}
      {receipt ? <ReceiptPhotoPage {...receipt} /> : null}
    </Document>,
  );
  return new Uint8Array(buffer);
}
