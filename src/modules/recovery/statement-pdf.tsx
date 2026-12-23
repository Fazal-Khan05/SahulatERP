import "server-only";
import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { formatDateTime } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { pdfText } from "@/lib/pdf-text";
import { formatIsoDate } from "@/modules/currencies/rules";
import { LetterheadPdf } from "@/modules/letterhead/pdf";
import type { LetterheadPictures } from "@/modules/letterhead/queries";
import { paletteFor, type Letterhead } from "@/modules/letterhead/rules";
import type { CustomerStatement } from "./queries";

// The PDF of a customer's ledger (their statement): the same as the printed page, on A4, under
// the company's letterhead and in its colour. A company that prints its invoices on a receipt
// roll gets the ledger on A4 too, in the Plain look: seven columns do not fit on a roll. The
// PDF's built-in font has Latin letters only, so typed text goes through pdfText().

const styles = StyleSheet.create({
  page: { paddingTop: 30, paddingBottom: 44, paddingHorizontal: 32, fontSize: 9, fontFamily: "Helvetica", color: "#111" },
  muted: { color: "#555" },
  between: { flexDirection: "row", justifyContent: "space-between" },
  title: { fontSize: 15, fontFamily: "Helvetica-Bold" },
  bold: { fontFamily: "Helvetica-Bold" },
  head: { flexDirection: "row", paddingVertical: 4, paddingHorizontal: 4, marginTop: 12, fontFamily: "Helvetica-Bold", borderWidth: 0.75 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#ccc", paddingVertical: 3, paddingHorizontal: 4 },
  foot: { flexDirection: "row", borderTopWidth: 1, borderBottomWidth: 1, paddingVertical: 4, paddingHorizontal: 4, fontFamily: "Helvetica-Bold" },
  heading: { fontSize: 11, fontFamily: "Helvetica-Bold", marginTop: 18, marginBottom: 2 },
  footer: { position: "absolute", bottom: 18, left: 32, right: 32, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: "#555" },
});

const col = { date: { width: 62 }, what: { flexGrow: 1, flexBasis: 0, paddingRight: 4 }, number: { width: 92 }, amount: { width: 76, textAlign: "right" as const } };
const balance = (amount: CustomerStatement["statement"]["closing"]) => (amount.isNegative() ? `${formatAmount(amount.abs())} CR` : formatAmount(amount));

export type StatementPdfProps = { data: CustomerStatement; letterhead: Letterhead; pictures: LetterheadPictures; printedAt: Date };

/** The ledger's pages, without the PDF around them, so they can also go inside a PDF of several parts. */
export function StatementPages({ data, letterhead, pictures, printedAt }: StatementPdfProps) {
  const { statement } = data;
  const colours = paletteFor(letterhead.template, letterhead.accent);
  const name = pdfText(data.customer.name, data.customer.code ?? "Customer");
  const address = data.customer.address ? pdfText(data.customer.address, "") : "";
  return (
    <Page size="A4" style={styles.page}>
      <LetterheadPdf letterhead={letterhead} pictures={pictures} />
      <View style={[styles.between, { alignItems: "flex-end", marginTop: 14, marginBottom: 10 }]}>
        <Text style={[styles.title, { color: colours.ink }]}>Customer ledger</Text>
        <Text>
          {formatIsoDate(data.from)} to {formatIsoDate(data.to)}
        </Text>
      </View>
      <Text style={styles.bold}>
        {name}
        {data.customer.code ? ` (${pdfText(data.customer.code, "")})` : ""}
      </Text>
      {address ? <Text>{address}</Text> : null}
      {data.customer.ntn ? <Text>NTN {data.customer.ntn}</Text> : null}

      <View style={[styles.head, { backgroundColor: colours.fill, color: colours.on, borderColor: colours.ink }]} fixed>
        <Text style={col.date}>Date</Text>
        <Text style={col.what}>What</Text>
        <Text style={col.number}>Number</Text>
        <Text style={col.amount}>Debit</Text>
        <Text style={col.amount}>Credit</Text>
        <Text style={col.amount}>Balance</Text>
      </View>
      <View style={styles.row}>
        <Text style={col.date}>{formatIsoDate(data.from)}</Text>
        <Text style={[col.what, styles.bold]}>Balance brought forward</Text>
        <Text style={col.number} />
        <Text style={col.amount} />
        <Text style={col.amount} />
        <Text style={[col.amount, styles.bold]}>{balance(statement.opening)}</Text>
      </View>
      {statement.rows.map((row, index) => (
        <View key={index} style={styles.row} wrap={false}>
          <Text style={col.date}>{formatIsoDate(row.date)}</Text>
          <Text style={col.what}>{row.what}</Text>
          <Text style={col.number}>{row.number ?? ""}</Text>
          <Text style={col.amount}>{row.debit.isZero() ? "" : formatAmount(row.debit)}</Text>
          <Text style={col.amount}>{row.credit.isZero() ? "" : formatAmount(row.credit)}</Text>
          <Text style={col.amount}>{balance(row.balance)}</Text>
        </View>
      ))}
      <View style={[styles.foot, { borderColor: colours.ink, backgroundColor: colours.soft }]} wrap={false}>
        <Text style={col.date} />
        <Text style={col.what}>Closing balance on {formatIsoDate(data.to)}</Text>
        <Text style={[col.number, { width: 40 }]} />
        <Text style={col.amount}>{formatAmount(statement.debits)}</Text>
        <Text style={col.amount}>{formatAmount(statement.credits)}</Text>
        <Text style={col.amount}>{balance(statement.closing)}</Text>
      </View>
      {statement.closing.isNegative() ? <Text style={[styles.muted, { marginTop: 3 }]}>CR: paid ahead, more than was owed.</Text> : null}

      <Text style={styles.heading} minPresenceAhead={30}>
        Unpaid invoices today
      </Text>
      {data.open.length === 0 ? <Text>Nothing is unpaid.</Text> : null}
      {data.open.length > 0 ? (
        <View style={[styles.row, styles.muted]} wrap={false}>
          <Text style={col.number}>Number</Text>
          <Text style={col.what}>Dated and due</Text>
          <Text style={col.amount}>Amount</Text>
          <Text style={col.amount}>Still to pay</Text>
        </View>
      ) : null}
      {data.open.map((item) => (
        <View key={item.id} style={styles.row} wrap={false}>
          <Text style={col.number}>{item.number ?? "Opening balance"}</Text>
          <Text style={col.what}>
            {formatIsoDate(item.date)}, due {formatIsoDate(item.dueDate)}
          </Text>
          <Text style={col.amount}>{formatAmount(item.total)}</Text>
          <Text style={col.amount}>{formatAmount(item.outstanding)}</Text>
        </View>
      ))}

      <View style={styles.footer} fixed>
        <Text>
          Ledger of {name} · printed {formatDateTime(printedAt)} · {pdfText(letterhead.productName, "")}
        </Text>
        <Text render={({ subPageNumber, subPageTotalPages }) => `Page ${subPageNumber} of ${subPageTotalPages}`} />
      </View>
    </Page>
  );
}

/** The PDF's bytes. */
export async function renderStatementPdf(props: StatementPdfProps): Promise<Uint8Array> {
  const { data, letterhead } = props;
  const buffer = await renderToBuffer(
    <Document title={`Ledger ${data.customer.name} ${data.from} to ${data.to}`} author={letterhead.companyName} creator={letterhead.productName} producer={letterhead.productName}>
      <StatementPages {...props} />
    </Document>,
  );
  return new Uint8Array(buffer);
}

/** The file's name: the customer's code or "statement", and the period. Only letters, digits and dashes. */
export function statementFileName(data: Pick<CustomerStatement, "customer" | "from" | "to">): string {
  const who = (data.customer.code ?? "statement").replace(/[^A-Za-z0-9-]/g, "") || "statement";
  return `${who}-${data.from}-to-${data.to}.pdf`;
}
