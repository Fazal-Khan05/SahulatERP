import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { chequeDue, readChequeFilter, readOpeningAllocations, readPayment, settleOpening, type OpeningOwed } from "./rules";

// Batch C's pure rules for supplier payments: a payment by cheque, amounts set against opening
// bills, and the cheques register's filters.

const base = { date: "2026-11-10", supplierId: "s", branchId: "b", accountId: "a", amount: "1000" };
const owed: OpeningOwed[] = [
  { openingId: "o1", number: "OLD-7", date: "2026-06-10", dueDate: null, original: new Decimal("3000"), owed: new Decimal("2500") },
  { openingId: "o2", number: "OLD-8", date: "2026-12-01", dueDate: null, original: new Decimal("100"), owed: new Decimal("100") },
];

describe("a payment by cheque", () => {
  it("carries the cheque's number and the date written on it, which may be later than the payment", () => {
    const read = readPayment({ ...base, method: "cheque", chequeNumber: "  000123 ", chequeDate: "2026-12-25" });
    expect(read.ok && read.payment.cheque).toEqual({ number: "000123", date: "2026-12-25" });
  });
  it("is refused without a number or a date, or with a number too long", () => {
    expect(readPayment({ ...base, method: "cheque", chequeDate: "2026-12-25" })).toEqual({ ok: false, reason: "Enter the cheque's number." });
    expect(readPayment({ ...base, method: "cheque", chequeNumber: "1" })).toEqual({ ok: false, reason: "Enter the date written on the cheque." });
    expect(readPayment({ ...base, method: "cheque", chequeNumber: "1".repeat(41), chequeDate: "2026-12-25" })).toMatchObject({ ok: false, reason: expect.stringContaining("at most 40") });
    expect(readPayment({ ...base, method: "barter" })).toEqual({ ok: false, reason: "Choose how the money was paid." });
  });
  it("is no cheque for cash or a transfer, whatever else was typed", () => {
    const read = readPayment({ ...base, method: "transfer", chequeNumber: "000123", chequeDate: "2026-12-25" });
    expect(read.ok && read.payment.cheque).toBeNull();
    const plain = readPayment(base);
    expect(plain.ok && plain.payment.cheque).toBeNull();
  });
});

describe("amounts set against opening bills", () => {
  it("leaves out empty and nil rows, refuses a bad amount and the same bill twice", () => {
    expect(readOpeningAllocations([{ openingId: "o1", amount: "" }, { openingId: "o2", amount: "0.00" }, { openingId: "o1", amount: "10" }])).toEqual({ ok: true, allocations: [{ openingId: "o1", amount: new Decimal("10") }] });
    expect(readOpeningAllocations([{ openingId: "o1", amount: "1,000" }])).toMatchObject({ ok: false, reason: expect.stringMatching(/^Opening bill 1: /) });
    expect(readOpeningAllocations([{ openingId: "o1", amount: "1" }, { openingId: "o1", amount: "2" }])).toEqual({ ok: false, reason: "An opening bill is on the payment twice." });
  });
  it("is no more than is owed on each, dated on or before the day, in all no more than is left", () => {
    expect(settleOpening(new Decimal("3000"), "2026-11-10", [{ openingId: "o1", amount: new Decimal("2500") }], owed)).toEqual({ ok: true, settled: new Decimal("2500"), left: new Decimal("500") });
    expect(settleOpening(new Decimal("3000"), "2026-11-10", [{ openingId: "o1", amount: new Decimal("2500.01") }], owed)).toMatchObject({ ok: false, reason: "Opening bill OLD-7: 2500.00 is still owed on it, so 2500.01 cannot be set against it." });
    expect(settleOpening(new Decimal("3000"), "2026-11-10", [{ openingId: "o2", amount: new Decimal("1") }], owed)).toMatchObject({ ok: false, reason: expect.stringContaining("after this day") });
    expect(settleOpening(new Decimal("100"), "2026-11-10", [{ openingId: "o1", amount: new Decimal("200") }], owed)).toMatchObject({ ok: false, reason: "200.00 is set against opening bills, more than is left: 100.00." });
    expect(settleOpening(new Decimal("100"), "2026-11-10", [{ openingId: "nope", amount: new Decimal("1") }], owed)).toMatchObject({ ok: false });
  });
});

describe("the cheques register", () => {
  it("shows the cheques waiting for the bank unless asked otherwise, and ignores what it cannot read", () => {
    expect(readChequeFilter({})).toEqual({ status: "issued", supplierId: null, from: null, to: null });
    expect(readChequeFilter({ status: "all", supplier: "0F8A3D1E-2B4C-4D5E-8F9A-0B1C2D3E4F50", from: "2026-11-01", to: "30-11-2026" })).toEqual({
      status: "all",
      supplierId: "0f8a3d1e-2b4c-4d5e-8f9a-0b1c2d3e4f50",
      from: "2026-11-01",
      to: null,
    });
    expect(readChequeFilter({ status: "draft", supplier: "1 or 1=1" })).toEqual({ status: "issued", supplierId: null, from: null, to: null });
    expect(readChequeFilter({ status: "stopped" }).status).toBe("stopped");
  });
  it("says when a cheque falls due", () => {
    expect(chequeDue("2026-12-25", "2026-12-02")).toEqual({ due: false, days: 23 });
    expect(chequeDue("2026-12-02", "2026-12-02")).toEqual({ due: true, days: 0 });
    expect(chequeDue("2026-11-30", "2026-12-02")).toEqual({ due: true, days: -2 });
  });
});
