import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { buildStatement } from "@/modules/recovery/rules";
import { creditTotal, readRefund } from "./rules";

const ok = { customerId: "c", date: "2026-11-10", accountId: "a", amount: "1,250.50", reference: "  Slip   9 ", memo: "" };

describe("a refund as typed", () => {
  it("is cleaned, with the amount in rupees and paisa", () => {
    const read = readRefund(ok, "2026-12-02");
    expect(read.ok && { ...read.refund, amount: read.refund.amount.toFixed(2) }).toEqual({ customerId: "c", date: "2026-11-10", accountId: "a", amount: "1250.50", reference: "Slip 9", memo: null });
  });

  it("is refused without a customer, a date that has come, an account, or an amount above nothing", () => {
    expect(readRefund({ ...ok, customerId: "" }, "2026-12-02")).toEqual({ ok: false, reason: "Choose the customer the money is paid back to." });
    expect(readRefund({ ...ok, date: "2026-12-03" }, "2026-12-02")).toEqual({ ok: false, reason: "That date has not come yet." });
    expect(readRefund({ ...ok, date: "10-11-2026" }, "2026-12-02")).toEqual({ ok: false, reason: "Enter the date." });
    expect(readRefund({ ...ok, accountId: " " }, "2026-12-02")).toEqual({ ok: false, reason: "Choose the cash or bank account the money is paid out of." });
    expect(readRefund({ ...ok, amount: "0" }, "2026-12-02").ok).toBe(false);
    expect(readRefund({ ...ok, amount: "10.005" }, "2026-12-02").ok).toBe(false);
    expect(readRefund({ ...ok, reference: "x".repeat(61) }, "2026-12-02").ok).toBe(false);
    expect(readRefund({ ...ok, memo: "x".repeat(301) }, "2026-12-02").ok).toBe(false);
  });

  it("adds up the credit of every source", () => {
    expect(creditTotal([{ left: new Decimal("0.10") }, { left: new Decimal("0.20") }]).toFixed(2)).toBe("0.30");
    expect(creditTotal([]).toFixed(2)).toBe("0.00");
  });
});

describe("the customer statement", () => {
  const line = (sourceType: string, number: string | null, debit: string, credit: string, at: number) => ({ date: "2026-11-10", writtenAt: new Date(at), sourceType, number, debit: new Decimal(debit), credit: new Decimal(credit) });

  it("says what a refund and a write-off were, and what became of them", () => {
    const statement = buildStatement({ debit: new Decimal(0), credit: new Decimal(500) }, [
      line("customer_refund", "CR-2627-00001", "500", "0", 1),
      line("reversal", "CR-2627-00001 cancelled", "0", "500", 2),
      line("bad_debt", "BD-2627-00001", "0", "200", 3),
      line("reversal", "BD-2627-00001 undone", "200", "0", 4),
      line("reversal", null, "100", "0", 5),
    ]);
    expect(statement.rows.map((r) => r.what)).toEqual(["Money paid back", "Refund cancelled", "Written off as bad debt", "Write-off undone", "Receipt taken back"]);
    expect(statement.closing.toFixed(2)).toBe("-400.00");
  });
});
