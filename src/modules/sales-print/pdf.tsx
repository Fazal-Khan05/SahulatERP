import "server-only";
import type { ComponentProps, ReactNode } from "react";
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { formatDateTime } from "@/lib/format";
import { pdfText } from "@/lib/pdf-text";
import { LetterheadPdf, pictureSource } from "@/modules/letterhead/pdf";
import type { LetterheadPictures } from "@/modules/letterhead/queries";
import { contactLines, numberLines, paletteFor, type Letterhead, type Palette } from "@/modules/letterhead/rules";
import { fitColumns, type PrintedColumn } from "./rules";
import type { PrintView } from "./view";

// The PDF of a printed sales document in each of the four templates: the same view as the
// printed page (./html.tsx), on A4, or for the Receipt on a roll 80 mm wide and as long as it is.
//
// SalesDocumentPages gives the pages alone, so that a PDF of several documents can hold them.
// The view must have been through viewForPdf(): the font has Latin letters only.

export type SalesPdfProps = { view: PrintView; letterhead: Letterhead; pictures: LetterheadPictures; printedAt: Date };

const MARGIN = 32;
const WIDTH = 595.28 - MARGIN * 2;
const ROLL = 226.77; // 80 mm

const styles = StyleSheet.create({
  page: { paddingTop: 30, paddingBottom: 44, paddingHorizontal: MARGIN, fontSize: 9, fontFamily: "Helvetica", color: "#111" },
  bold: { fontFamily: "Helvetica-Bold" },
  muted: { color: "#555" },
  between: { flexDirection: "row", justifyContent: "space-between" },
  heading: { fontSize: 7.5, color: "#555", textTransform: "uppercase", marginBottom: 2, letterSpacing: 0.3 },
  cancelled: { marginTop: 8, padding: 6, borderWidth: 1, borderColor: "#b91c1c", color: "#b91c1c", fontFamily: "Helvetica-Bold" },
  words: { marginTop: 8, fontFamily: "Helvetica-Oblique" },
  footer: { position: "absolute", bottom: 18, left: MARGIN, right: MARGIN, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: "#555" },
});

function Cancelled({ view }: { view: PrintView }) {
  return view.cancelled === null ? null : <Text style={styles.cancelled}>Cancelled{view.cancelled ? `: ${view.cancelled}` : ""}</Text>;
}

/** `roll`: on a page of no set length nothing is held together, or the PDF makes a second page for it. */
function Block({ heading, children, top = 12, roll = false }: { heading: string; children: string | null; top?: number; roll?: boolean }) {
  return children === null ? null : (
    <View style={{ marginTop: top }} wrap={roll}>
      <Text style={styles.heading}>{heading}</Text>
      <Text>{children}</Text>
    </View>
  );
}

function Facts({ facts, width }: { facts: PrintView["facts"]; width: number }) {
  return (
    <View style={{ width, flexShrink: 0 }}>
      {facts.map(([label, value]) => (
        <View key={label} style={[styles.between, { marginBottom: 2 }]}>
          <Text style={styles.muted}>{label}</Text>
          <Text style={{ maxWidth: width * 0.62, textAlign: "right" }}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

function Buyer({ view }: { view: PrintView }) {
  return (
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, paddingRight: 20 }}>
      <Text style={styles.heading}>{view.buyerHeading}</Text>
      {view.buyer.map((line, index) => (
        <Text key={index} style={index === 0 ? { fontFamily: "Helvetica-Bold", fontSize: 11 } : undefined}>
          {line}
        </Text>
      ))}
      {view.contacts.length > 0 ? <Text>Phone {view.contacts.join(", ")}</Text> : null}
      {view.salesperson ? <Text style={{ marginTop: 3 }}>Salesperson: {view.salesperson}</Text> : null}
    </View>
  );
}

/** The lines. The heading row comes again on every page the lines run on to. `bordered` draws every cell's box. */
function Lines({ columns, rows, total, colours, bordered }: { columns: PrintedColumn[]; rows: string[][]; total: string[] | null; colours: Palette; bordered: boolean }) {
  const { size, padding, widths } = fitColumns({ columns, rows: total ? [...rows, total] : rows, width: WIDTH - (bordered ? 1 : 0) });
  const line = bordered ? "#555" : "#ccc";
  const cell = (at: number, text: string, key: number) => (
    <Text key={key} style={{ width: widths[at], paddingHorizontal: padding / 2, paddingVertical: 3.5, textAlign: columns[at].numeric ? "right" : "left", ...(bordered && at > 0 ? { borderLeftWidth: 0.5, borderLeftColor: line } : {}) }}>
      {text}
    </Text>
  );
  return (
    <View style={{ fontSize: size, ...(bordered ? { borderWidth: 0.5, borderColor: line } : {}) }}>
      <View style={{ flexDirection: "row", backgroundColor: colours.fill, color: colours.on, fontFamily: "Helvetica-Bold", borderBottomWidth: bordered ? 0.5 : 1, borderBottomColor: bordered ? line : colours.ink }} fixed>
        {columns.map((column, at) => cell(at, column.label, at))}
      </View>
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} style={{ flexDirection: "row", ...(bordered && !total && rowIndex === rows.length - 1 ? {} : { borderBottomWidth: 0.5, borderBottomColor: line }) }} wrap={false}>
          {row.map((text, at) => cell(at, text, at))}
        </View>
      ))}
      {total ? (
        <View style={{ flexDirection: "row", fontFamily: "Helvetica-Bold", backgroundColor: colours.soft }} wrap={false}>
          {total.map((text, at) => cell(at, text, at))}
        </View>
      ) : null}
    </View>
  );
}

const pair = (label: string, amount: string, style: ComponentProps<typeof View>["style"], key?: string): ReactNode => (
  <View key={key ?? label} style={[styles.between, { paddingVertical: 2.5 }, style]}>
    <Text>{label}</Text>
    <Text>{amount}</Text>
  </View>
);

function Signatures({ view }: { view: PrintView }) {
  if (view.signatures.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 24, marginTop: 40 }} wrap={false}>
      {view.signatures.map((signature, index) => (
        <View key={index} style={{ flexGrow: 1, flexBasis: 0, maxWidth: 220, textAlign: "center" }}>
          <Text style={{ minHeight: 12 }}>{signature.name}</Text>
          <Text style={{ borderTopWidth: 0.75, borderTopColor: "#111", paddingTop: 3, marginTop: 2, color: "#555" }}>{signature.label}</Text>
        </View>
      ))}
    </View>
  );
}

function Footer({ view, letterhead, printedAt }: Omit<SalesPdfProps, "pictures">) {
  return (
    <View style={styles.footer} fixed>
      <Text>
        {view.title} {view.number} · printed {formatDateTime(printedAt)} · {pdfText(letterhead.productName, "")}
      </Text>
      <Text render={({ subPageNumber, subPageTotalPages }) => `Page ${subPageNumber} of ${subPageTotalPages}`} />
    </View>
  );
}

function ClassicPage(props: SalesPdfProps) {
  const { view, letterhead, pictures } = props;
  const colours = paletteFor("classic", letterhead.accent);
  const totals = view.table.totals;
  return (
    <Page size="A4" style={styles.page}>
      <LetterheadPdf letterhead={letterhead} pictures={pictures} />
      <Text style={{ fontSize: 22, fontFamily: "Helvetica-Bold", textAlign: "center", color: colours.ink, marginTop: 10 }}>{view.title}</Text>
      <Cancelled view={view} />
      <View style={[styles.between, { marginTop: 8, marginBottom: 12 }]}>
        <Buyer view={view} />
        <Facts facts={[[`${view.title.includes("nvoice") ? "Invoice" : view.title} no.`, view.number], ...view.facts]} width={200} />
      </View>
      <Lines {...view.classic} colours={colours} bordered />
      <View style={[styles.between, { marginTop: 10 }]} wrap={false}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, paddingRight: 24 }}>
          <Block heading="Bank details" top={0}>
            {view.bankDetails}
          </Block>
        </View>
        {totals.length > 0 ? (
          <View style={{ width: 220, padding: 8, backgroundColor: colours.soft, borderWidth: 0.75, borderColor: colours.line }}>
            {totals.map((total) => pair(total.strong && view.balance ? "Net subtotal" : total.label, total.amount, total.strong ? styles.bold : {}, total.label))}
            {view.balance ? pair("Previous amount", view.balance.previous, {}) : null}
            {view.balance ? pair("Total balance", view.balance.total, { fontFamily: "Helvetica-Bold", fontSize: 11, borderTopWidth: 1, borderTopColor: colours.ink, marginTop: 2, paddingTop: 5 }) : null}
          </View>
        ) : null}
      </View>
      {view.words ? <Text style={styles.words}>{view.words}</Text> : null}
      <Block heading="Notes">{view.notes}</Block>
      {/* Together, so that a page never holds the signature lines alone. */}
      <View wrap={false}>
        <Signatures view={view} />
        {view.terms ? (
          <View style={{ marginTop: 20, padding: 8, backgroundColor: colours.fill, color: colours.on, fontSize: 8 }}>
            <Text style={[styles.bold, { marginBottom: 2 }]}>Terms and conditions</Text>
            <Text>{view.terms}</Text>
          </View>
        ) : null}
      </View>
      <Footer {...props} />
    </Page>
  );
}

/** Modern, and Plain with no colour and nothing filled: the same arrangement. */
function ModernPage(props: SalesPdfProps & { plain: boolean }) {
  const { view, letterhead, pictures, plain } = props;
  const colours = paletteFor(plain ? "plain" : "modern", letterhead.accent);
  return (
    <Page size="A4" style={styles.page}>
      {plain ? null : <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 6, backgroundColor: colours.fill }} />}
      <LetterheadPdf letterhead={letterhead} pictures={pictures} />
      <View style={[styles.between, { alignItems: "flex-end", marginTop: 14 }]}>
        <Text style={{ fontSize: plain ? 16 : 20, fontFamily: "Helvetica-Bold", color: colours.ink }}>{view.title}</Text>
        <Text style={{ fontSize: 12, fontFamily: "Helvetica-Bold" }}>{view.number}</Text>
      </View>
      <Cancelled view={view} />
      <View style={[styles.between, { marginTop: 12, marginBottom: 14, ...(plain ? {} : { padding: 10, borderRadius: 6, backgroundColor: colours.soft }) }]}>
        <Buyer view={view} />
        <Facts facts={view.facts} width={190} />
      </View>
      <Lines columns={view.table.columns} rows={view.table.rows} total={null} colours={colours} bordered={false} />
      {view.table.totals.length > 0 ? (
        <View style={{ marginTop: 6, marginLeft: "auto", width: 230 }} wrap={false}>
          {view.table.totals.map((total) =>
            pair(total.label, total.amount, total.strong ? { fontFamily: "Helvetica-Bold", fontSize: 11, ...(plain ? { borderTopWidth: 1, borderTopColor: "#111" } : { backgroundColor: colours.fill, color: colours.on, borderRadius: 4, paddingHorizontal: 8, paddingVertical: 5, marginTop: 2 }) } : { paddingHorizontal: plain ? 0 : 8 }),
          )}
          {view.balance ? pair("Previous amount", view.balance.previous, { paddingHorizontal: plain ? 0 : 8, marginTop: 2 }) : null}
          {view.balance ? pair("Total balance", view.balance.total, { fontFamily: "Helvetica-Bold", paddingHorizontal: plain ? 0 : 8, borderTopWidth: 0.75, borderTopColor: colours.line }) : null}
        </View>
      ) : null}
      {view.words ? <Text style={styles.words}>{view.words}</Text> : null}
      <Block heading="Notes">{view.notes}</Block>
      {/* Together, so that a page never holds the signature lines alone. */}
      <View wrap={false}>
        <Block heading="Bank details">{view.bankDetails}</Block>
        <Block heading="Terms and conditions">{view.terms}</Block>
        <Signatures view={view} />
      </View>
      <Footer {...props} />
    </Page>
  );
}

const RULE = { borderTopWidth: 0.75, borderTopColor: "#111", borderTopStyle: "dashed" as const, marginTop: 5, paddingTop: 5 };

/** One page with no height given: the PDF is as long as what is on it, as a till roll is. */
function ReceiptPage({ view, letterhead, pictures, printedAt }: SalesPdfProps) {
  const logo = pictureSource(pictures.logo);
  const picture = pictureSource(pictures.picture);
  const head = [...contactLines(letterhead), ...numberLines(letterhead)].map((line) => pdfText(line, "")).filter(Boolean);
  return (
    <Page size={{ width: ROLL }} style={{ padding: 11, paddingBottom: 20, fontSize: 8, fontFamily: "Helvetica", color: "#000" }}>
      <View style={{ alignItems: "center", textAlign: "center" }}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture has no alt text */}
        {logo ? <Image src={logo} style={{ height: 40, maxWidth: 140, objectFit: "contain", marginBottom: 4 }} /> : null}
        <Text style={{ fontFamily: "Helvetica-Bold", fontSize: letterhead.companyName.length > 36 ? 10 : 13 }}>{pdfText(letterhead.companyName)}</Text>
        {head.map((line, index) => (
          <Text key={index}>{line}</Text>
        ))}
        <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 11, marginTop: 6 }}>{view.title}</Text>
        <Text style={styles.bold}>{view.number}</Text>
      </View>
      <Cancelled view={view} />
      <View style={RULE}>
        {view.buyer.map((line, index) => (
          <Text key={index} style={index === 0 ? styles.bold : undefined}>
            {line}
          </Text>
        ))}
        {view.contacts.length > 0 ? <Text>{view.contacts.join(", ")}</Text> : null}
        {view.facts.map(([label, value]) => pair(label, value, { paddingVertical: 0.5 }))}
        {view.salesperson ? pair("Salesperson", view.salesperson, { paddingVertical: 0.5 }) : null}
      </View>
      <View style={RULE}>
        {view.receipt.map((line, index) => (
          <View key={index} style={{ marginBottom: 4 }}>
            <Text style={styles.bold}>{line.name}</Text>
            <View style={styles.between}>
              <Text style={{ flexShrink: 1, paddingRight: 6 }}>{line.detail}</Text>
              {line.amount ? <Text>{line.amount}</Text> : null}
            </View>
            {line.tax ? <Text style={{ fontSize: 7 }}>{line.tax}</Text> : null}
          </View>
        ))}
      </View>
      {view.table.totals.length > 0 ? (
        <View style={RULE}>
          {view.table.totals.map((total) => pair(total.label, total.amount, total.strong ? { fontFamily: "Helvetica-Bold", fontSize: 10 } : { paddingVertical: 1 }))}
          {view.balance ? pair("Previous amount", view.balance.previous, { paddingVertical: 1 }) : null}
          {view.balance ? pair("Total balance", view.balance.total, { fontFamily: "Helvetica-Bold", paddingVertical: 1 }) : null}
        </View>
      ) : null}
      {view.words ? <Text style={{ marginTop: 4, fontFamily: "Helvetica-Oblique" }}>{view.words}</Text> : null}
      <Block heading="Notes" top={6} roll>
        {view.notes}
      </Block>
      <Block heading="Bank details" top={6} roll>
        {view.bankDetails}
      </Block>
      {view.signatures.map((signature, index) => (
        <View key={index} style={{ marginTop: 22 }}>
          {signature.name ? <Text>{signature.name}</Text> : null}
          <Text style={{ borderTopWidth: 0.75, borderTopColor: "#111", paddingTop: 2 }}>{signature.label}</Text>
        </View>
      ))}
      <Block heading="Terms and conditions" top={8} roll>
        {view.terms}
      </Block>
      {picture ? (
        <View style={{ alignItems: "center", marginTop: 8 }}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture has no alt text */}
          <Image src={picture} style={{ width: 80, height: 80, objectFit: "contain" }} />
        </View>
      ) : null}
      <Text style={{ marginTop: 8, fontSize: 7, textAlign: "center" }}>
        Printed {formatDateTime(printedAt)} · {pdfText(letterhead.productName, "")}
      </Text>
    </Page>
  );
}

/** The document's pages, without the PDF around them. */
export function SalesDocumentPages(props: SalesPdfProps) {
  switch (props.letterhead.template) {
    case "classic":
      return <ClassicPage {...props} />;
    case "receipt":
      return <ReceiptPage {...props} />;
    default:
      return <ModernPage {...props} plain={props.letterhead.template === "plain"} />;
  }
}

/** The PDF's bytes. */
export async function renderSalesPdf(props: SalesPdfProps): Promise<Uint8Array> {
  const { view, letterhead } = props;
  const buffer = await renderToBuffer(
    <Document title={`${view.title} ${view.number}`} author={letterhead.companyName} creator={letterhead.productName} producer={letterhead.productName}>
      <SalesDocumentPages {...props} />
    </Document>,
  );
  return new Uint8Array(buffer);
}
