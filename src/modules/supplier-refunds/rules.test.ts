import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { readRefund, takeBack, type RefundSource } from "./rules";

// Money back from a supplier, as typed, and what it may take back.

const key = "0f8a3d1e-2b4c-4d5e-8f9a-0b1c2d3e4f50";
const base = { key, date: "2026-11-10", supplierId: "s", branchId: "b", accountId: "a" };
const sources: RefundSource[] = [
  { kind: "payment", id: "p1", number: "PV-2627-00001", date: "2026-11-01", left: new Decimal("5000") },
  { kind: "return", id: "r1", number: "DB-2627-00001", date: "2026-11-05", left: new Decimal("1000") },
  { kind: "payment", id: "p2", number: "PV-2627-00009", date: "2026-11-20", left: new Decimal("700") },
];

describe("reading money back", () => {
  it("keeps the lines with an amount, and refuses a form with none", () => {
    const read = readRefund({ ...base, reference: " slip 9 ", lines: [{ kind: "payment", id: "p1", amount: "2000" }, { kind: "return", id: "r1", amount: "" }, { kind: "return", id: "r1", amount: "0" }] });
    expect(read).toEqual({ ok: true, refund: { ...base, reference: "slip 9", note: null, lines: [{ kind: "payment", id: "p1", amount: new Decimal("2000") }] } });
    expect(readRefund({ ...base, lines: [] })).toMatchObject({ ok: false, reason: expect.stringContaining("at least one") });
  });
  it("refuses what it cannot read", () => {
    expect(readRefund({ ...base, key: "x", lines: [] })).toMatchObject({ ok: false, reason: expect.stringContaining("Reload") });
    expect(readRefund({ ...base, date: "10-11-2026" })).toEqual({ ok: false, reason: "Enter the day the money came back." });
    expect(readRefund({ ...base, accountId: "" })).toEqual({ ok: false, reason: "Choose the cash or bank account the money came into." });
    expect(readRefund({ ...base, lines: [{ kind: "loan", id: "p1", amount: "1" }] })).toMatchObject({ ok: false });
    expect(readRefund({ ...base, lines: [{ kind: "payment", id: "p1", amount: "1.001" }] })).toMatchObject({ ok: false, reason: expect.stringMatching(/^Line 1: /) });
    expect(readRefund({ ...base, lines: [{ kind: "payment", id: "p1", amount: "1" }, { kind: "payment", id: "p1", amount: "2" }] })).toMatchObject({ ok: false, reason: "A payment or a return is on the form twice." });
  });
});

describe("what money back takes", () => {
  it("is no more than is left of each, dated on or before the day, split into advances and returns' credits", () => {
    const worked = takeBack("2026-11-10", [{ kind: "payment", id: "p1", amount: new Decimal("2000") }, { kind: "return", id: "r1", amount: new Decimal("1000") }], sources);
    expect(worked).toEqual({ ok: true, total: new Decimal("3000"), advances: new Decimal("2000"), credits: new Decimal("1000") });
    expect(takeBack("2026-11-10", [{ kind: "return", id: "r1", amount: new Decimal("1000.01") }], sources)).toEqual({ ok: false, reason: "DB-2627-00001: 1000.00 is left of it, so 1000.01 cannot come back of it." });
    expect(takeBack("2026-11-10", [{ kind: "payment", id: "p2", amount: new Decimal("1") }], sources)).toMatchObject({ ok: false, reason: expect.stringContaining("after the day the money came back") });
    // A return's id is not a payment's.
    expect(takeBack("2026-11-10", [{ kind: "payment", id: "r1", amount: new Decimal("1") }], sources)).toMatchObject({ ok: false });
  });
});
