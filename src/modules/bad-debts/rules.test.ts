import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { readWriteOff, writeOffTotal, type WriteOffTarget } from "./rules";

const open: WriteOffTarget[] = [
  { kind: "invoice", id: "i1", number: "SI-2627-00001", outstanding: new Decimal("6000") },
  { kind: "invoice", id: "i2", number: "SI-2627-00002", outstanding: new Decimal("118.00") },
  { kind: "opening", id: "o1", number: null, outstanding: new Decimal("50") },
];
const ok = { customerId: "c", date: "2026-11-15", reason: "  Shop   closed ", amounts: { i1: "6,000", i2: "", o1: "25.5" } };

describe("a write-off as typed", () => {
  it("takes the invoices with an amount, and leaves the blank ones out", () => {
    const read = readWriteOff(ok, open, "2026-12-02");
    expect(read.ok && read.writeOff.lines.map((l) => `${l.kind} ${l.id} ${l.amount.toFixed(2)}`)).toEqual(["invoice i1 6000.00", "opening o1 25.50"]);
    expect(read.ok && read.writeOff.reason).toBe("Shop closed");
    expect(read.ok && writeOffTotal(read.writeOff.lines).toFixed(2)).toBe("6025.50");
  });

  it("refuses more than is still owed, nothing at all, no reason, or a day that has not come", () => {
    expect(readWriteOff({ ...ok, amounts: { i2: "118.01" } }, open, "2026-12-02")).toEqual({ ok: false, reason: "SI-2627-00002: at most 118.00 is still owed on it." });
    expect(readWriteOff({ ...ok, amounts: { o1: "abc" } }, open, "2026-12-02")).toMatchObject({ ok: false, reason: expect.stringContaining("the opening balance:") });
    expect(readWriteOff({ ...ok, amounts: {} }, open, "2026-12-02")).toEqual({ ok: false, reason: "Enter what is written off of at least one invoice." });
    // An id that is not one of the customer's unpaid invoices is never sent.
    expect(readWriteOff({ ...ok, amounts: { other: "10" } }, open, "2026-12-02")).toEqual({ ok: false, reason: "Enter what is written off of at least one invoice." });
    expect(readWriteOff({ ...ok, reason: "no" }, open, "2026-12-02")).toEqual({ ok: false, reason: "Say why the debt is written off, in 3 to 300 characters." });
    expect(readWriteOff({ ...ok, date: "2026-12-03" }, open, "2026-12-02")).toEqual({ ok: false, reason: "That date has not come yet." });
    expect(readWriteOff({ ...ok, customerId: "" }, open, "2026-12-02")).toEqual({ ok: false, reason: "Choose the customer." });
  });
});
