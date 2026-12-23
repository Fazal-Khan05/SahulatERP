import Decimal from "decimal.js";
import type { PrintableDocument } from "./queries";
import { amountInWords, printTitle } from "./rules";

// A made-up invoice for the live preview in Settings. Nobody in it is real. The sales tax rate is
// the company's own standard rate, given by whoever asks: none is written here.

const LINES: [string, string, number, number, number | null][] = [
  ["BP-100", "Brake pad set, front, 70cc", 24, 450, 5],
  ["CH-428", "Chain kit 428H with sprockets", 10, 1850, null],
  ["HL-012", "Headlight assembly, clear glass", 6, 1200, 10],
];

/** The sample as a company that charges sales tax at `taxRate` percent, or with null charges none, would print it. */
export function sampleInvoice(taxRate: string | null): PrintableDocument {
  const taxed = taxRate !== null;
  const zero = new Decimal(0);
  const rate = new Decimal(taxRate ?? 0);
  const lines = LINES.map(([itemCode, description, pieces, price, discount], index) => {
    const gross = new Decimal(pieces).times(price);
    const discountAmount = gross.times(discount ?? 0).div(100);
    const value = gross.minus(discountAmount);
    const taxAmount = value.times(rate).div(100).toDecimalPlaces(2);
    return {
      id: itemCode,
      lineNo: index + 1,
      itemId: itemCode,
      itemCode,
      description,
      unitId: "pcs",
      unitCode: "pcs",
      unitFactor: new Decimal(1),
      quantity: new Decimal(pieces),
      baseQuantity: new Decimal(pieces),
      listPrice: null,
      priceSource: null,
      unitPrice: new Decimal(price),
      discountPercent: discount === null ? null : new Decimal(discount),
      discountAmount,
      taxKind: taxed ? ("standard" as const) : null,
      taxRate: rate,
      taxAmount,
      furtherTaxRate: zero,
      furtherTaxAmount: zero,
      furtherTaxReason: null,
      extraTaxAmount: zero,
      value,
      total: value.plus(taxAmount),
      sourceLineId: null,
      damagedQuantity: null,
    };
  });
  const sum = (pick: (line: (typeof lines)[number]) => Decimal) => lines.reduce((all, line) => all.plus(pick(line)), zero);
  const total = sum((line) => line.total);
  return {
    document: {
      id: "sample",
      kind: "invoice",
      status: "submitted",
      number: "SI-2627-00042",
      date: "2026-12-01",
      validUntil: null,
      customerId: "sample",
      customerName: "Sample Motors",
      customerArchived: false,
      warehouseId: "sample",
      warehouseName: "Main store",
      branchId: "sample",
      currency: "PKR",
      exchangeRate: new Decimal(1),
      taxed,
      pricesIncludeTax: false,
      furtherTaxExcluded: false,
      customerReference: null,
      notes: null,
      salespersonId: null,
      totals: { gross: sum((line) => line.quantity.times(line.unitPrice)), discount: sum((line) => line.discountAmount), value: sum((line) => line.value), tax: sum((line) => line.taxAmount), furtherTax: zero, extraTax: zero, total },
      creditLimit: null,
      creditExposure: null,
      creditOverrideReason: null,
      cancelReason: null,
      source: null,
      dueDate: "2026-12-31",
      createdBy: "sample",
      updatedAt: new Date(0),
      lines,
      shares: [],
    },
    title: printTitle("invoice", taxed),
    prices: true,
    buyer: { name: "Sample Motors", code: "C-014", phones: ["0300 0000000"], ntn: null, cnic: null, strn: null, address: "Shop 12, Sample Market", province: "punjab" },
    words: amountInWords(total, "PKR"),
    salesperson: "Sample Salesperson",
    previousBalance: new Decimal(18500),
  };
}
