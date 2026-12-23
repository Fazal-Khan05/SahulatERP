import type Decimal from "decimal.js";
import { formatAmount } from "@/lib/money";
import { pdfText } from "@/lib/pdf-text";
import { formatIsoDate } from "@/modules/currencies/rules";
import { MAX_SIGNATURES, type PrintSettings, type SignatureLine } from "@/modules/letterhead/rules";
import { PROVINCE_LABELS, type Province } from "@/modules/parties/rules";
import { KIND_LABELS } from "@/modules/sales/rules";
import type { PrintableDocument } from "./queries";
import { balanceText, classicTable, paymentTerm, printedTable, receiptLines, type PrintedTable, type ReceiptLine } from "./rules";

// What a printed sales document says, worked out once for the printed page and the PDF, whatever
// the template. No I/O: the live preview in Settings makes one in the browser.

export type PrintView = {
  title: string;
  number: string;
  /** Set on a cancelled document: it is printed, marked as cancelled, with the reason. */
  cancelled: string | null;
  buyerHeading: string;
  buyer: string[];
  /** The customer's phone numbers. */
  contacts: string[];
  salesperson: string | null;
  /** Date, due date and the rest, as label and value. */
  facts: [string, string][];
  table: PrintedTable;
  /** The same lines as the Classic template shows them. */
  classic: ReturnType<typeof classicTable>;
  /** And as a till roll does. */
  receipt: ReceiptLine[];
  /** On an invoice whose reader may see it: what the customer owed before it, and owes with it. */
  balance: { previous: string; total: string } | null;
  words: string | null;
  notes: string | null;
  /** Who signs, above a name and a label each. */
  signatures: SignatureLine[];
  /** Where to pay, on what asks for money or may come to. */
  bankDetails: string | null;
  terms: string | null;
};

const isProvince = (value: string | null): value is Province => value !== null && value in PROVINCE_LABELS;

export function printView(printable: PrintableDocument, settings: Pick<PrintSettings, "signatures" | "bankDetails" | "terms">): PrintView {
  const { document, buyer } = printable;
  const facts: [string, string][] = [["Date", formatIsoDate(document.date)]];
  if (document.validUntil) facts.push(["Valid until", formatIsoDate(document.validUntil)]);
  if (document.dueDate) facts.push(["Payment term", paymentTerm(document.date, document.dueDate)], ["Due", formatIsoDate(document.dueDate)]);
  if (buyer.code) facts.push(["Customer code", buyer.code]);
  if (document.customerReference) facts.push([document.kind === "credit_note" ? "Your debit note" : "Your reference", document.customerReference]);
  if (document.source?.number) facts.push([KIND_LABELS[document.source.kind], document.source.number]);
  if (document.kind === "delivery") facts.push(["From", document.warehouseName]);

  const buyerLines = [
    buyer.address ?? "",
    isProvince(buyer.province) ? PROVINCE_LABELS[buyer.province] : "",
    buyer.ntn ? `NTN ${buyer.ntn}` : "",
    buyer.strn ? `STRN ${buyer.strn}` : "",
    buyer.cnic ? `CNIC ${buyer.cnic}` : "",
  ].filter((line) => line !== "");

  const lines = { lines: document.lines, prices: printable.prices, taxed: document.taxed, pricesIncludeTax: document.pricesIncludeTax, formatAmount };
  const asksForMoney = document.kind === "invoice" || document.kind === "quotation" || document.kind === "order";
  const money = (amount: Decimal) => balanceText(amount, formatAmount);
  return {
    title: printable.title,
    number: document.number,
    cancelled: document.status === "cancelled" ? (document.cancelReason ?? "") : null,
    buyerHeading: document.kind === "delivery" ? "Deliver to" : document.kind === "invoice" ? "Bill to" : document.kind === "credit_note" ? "Credit to" : "For",
    buyer: [buyer.name, ...buyerLines],
    contacts: buyer.phones,
    salesperson: printable.salesperson,
    facts,
    table: printedTable({ ...lines, currency: document.currency, totals: document.totals }),
    classic: classicTable(lines),
    receipt: receiptLines(lines),
    balance: printable.previousBalance === null ? null : { previous: money(printable.previousBalance), total: money(printable.previousBalance.plus(document.totals.total)) },
    words: printable.words,
    notes: document.notes,
    // A delivery note is signed for when the goods are handed over; the rest by who the company named.
    signatures:
      document.kind === "delivery"
        ? [
            { name: "", label: "Delivered by" },
            { name: "", label: "Received by (name, signature and stamp)" },
          ]
        : settings.signatures.slice(0, MAX_SIGNATURES),
    bankDetails: asksForMoney && printable.prices ? settings.bankDetails : null,
    terms: asksForMoney ? settings.terms : null,
  };
}

/** Every text of a view as the PDF can draw it. A product named only in Urdu is given by its code. */
export function viewForPdf(view: PrintView, itemCodes: readonly string[]): PrintView {
  const safe = <T,>(value: T): T => {
    if (typeof value === "string") return pdfText(value) as T;
    if (Array.isArray(value)) return value.map((part) => safe(part)) as T;
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, safe(part)])) as T;
    return value;
  };
  const drawn = safe(view);
  const named = (name: string, at: number) => pdfText(name, itemCodes[at] ?? "-");
  return { ...drawn, receipt: drawn.receipt.map((line, at) => ({ ...line, name: named(view.receipt[at].name, at) })), classic: { ...drawn.classic, rows: view.classic.rows.map((row, at) => row.map((cell, column) => (column === 1 ? named(cell, at) : pdfText(cell)))) } };
}
