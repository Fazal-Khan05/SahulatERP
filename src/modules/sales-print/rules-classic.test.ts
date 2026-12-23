import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { balanceText, classicTable, fitColumns, netRate, paymentTerm, receiptLines, type LineToPrint } from "./rules";

const d = (value: string | number) => new Decimal(value);
const money = (amount: Decimal) => amount.toFixed(2);
const line = (more: Partial<LineToPrint> = {}): LineToPrint => ({ itemCode: "BP-100", description: "Brake pad", unitCode: "pc", quantity: d(3), unitPrice: d(100), discountPercent: null, taxKind: null, taxRate: d(0), taxAmount: d(0), furtherTaxAmount: d(0), extraTaxAmount: d(0), value: d(300), total: d(300), ...more });
const taxed = line({ taxKind: "standard", taxRate: d(18), taxAmount: d(54), total: d(354) });
const table = (lines: LineToPrint[], more: { prices?: boolean; taxed?: boolean } = {}) => classicTable({ lines, prices: true, taxed: false, pricesIncludeTax: false, formatAmount: money, ...more });

describe("the Classic template's lines", () => {
  it("shows quantity, product, price, percent, net rate and amount, added up", () => {
    const discounted = line({ discountPercent: d(5), value: d(285), total: d(285) });
    const { columns, rows, total } = table([line(), discounted]);
    expect(columns.map((column) => column.label)).toEqual(["Quantity", "Product name", "Price", "Percent", "Net rate", "Amount"]);
    expect(rows).toEqual([["3 pc", "Brake pad", "100.00", "", "100.00", "300.00"], ["3 pc", "Brake pad", "100.00", "5%", "95.00", "285.00"]]);
    expect(total).toEqual(["6 pc", "Total", "", "", "", "585.00"]);
  });

  it("adds the sales tax columns where there is tax, further and extra tax only where charged", () => {
    const plain = table([taxed], { taxed: true });
    expect(plain.columns.map((column) => column.label)).toEqual(["Quantity", "Product name", "Price", "Value excl. tax", "Tax rate", "Sales tax", "Amount"]);
    expect(plain.total).toEqual(["3 pc", "Total", "", "300.00", "", "54.00", "354.00"]);
    const all = table([{ ...taxed, discountPercent: d(10), furtherTaxAmount: d(12), extraTaxAmount: d(3) }], { taxed: true });
    expect(all.columns).toHaveLength(11);
    expect(all.rows[0]).toHaveLength(11);
    expect(all.total).toHaveLength(11);
  });

  it("does not add up different units, and shows no figure without prices", () => {
    expect(table([line(), line({ unitCode: "ctn" })]).total?.[0]).toBe("");
    expect(table([line()], { prices: false })).toEqual({ columns: [{ label: "Quantity", numeric: true }, { label: "Product name", numeric: false }], rows: [["3 pc", "Brake pad"]], total: null });
  });
});

it("gives a till roll its lines, with the tax on each", () => {
  expect(receiptLines({ lines: [{ ...taxed, discountPercent: d(5), furtherTaxAmount: d(12) }], prices: true, taxed: true, formatAmount: money })).toEqual([{ name: "Brake pad", detail: "3 pc x 100.00 less 5%", tax: "Sales tax 18% 54.00, further 12.00", amount: "354.00" }]);
  expect(receiptLines({ lines: [line()], prices: false, taxed: true, formatAmount: money })).toEqual([{ name: "Brake pad", detail: "3 pc", tax: null, amount: null }]);
});

it("says the payment term in days, the net rate to the paisa, and money paid ahead as CR", () => {
  expect(paymentTerm("2026-12-01", "2026-12-31")).toBe("30 days");
  expect(paymentTerm("2026-02-28", "2026-03-01")).toBe("1 day");
  expect(paymentTerm("2026-12-01", "2026-12-01")).toBe("0 days");
  expect(netRate({ unitPrice: d("99.99"), discountPercent: d("7.5") }).toFixed()).toBe("92.4908");
  expect(balanceText(d(-250), money)).toBe("250.00 CR");
  expect(balanceText(d(0), money)).toBe("0.00");
});

it("fits the widest table on the page by making its text smaller, with room left for the product", () => {
  const big = "12,34,56,789.00";
  const columns = table([{ ...taxed, discountPercent: d(10), furtherTaxAmount: d(12), extraTaxAmount: d(3) }], { taxed: true }).columns;
  const { size, widths } = fitColumns({ columns, rows: [columns.map((column) => (column.numeric ? big : "Brake pad"))], width: 531 });
  expect(size).toBeLessThan(9);
  expect(widths.reduce((sum, width) => sum + width, 0)).toBeLessThanOrEqual(531.01);
  expect(widths[1]).toBeGreaterThanOrEqual(60);
  expect(fitColumns({ columns: table([line()]).columns, rows: table([line()]).rows, width: 531 }).size).toBe(9);
});
