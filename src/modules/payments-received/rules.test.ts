import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { tableToCsv, type Cell, type ReportTable } from "@/modules/reports/rules";
import {
  COUNTING_RULE,
  NO_SUMS,
  byFiscalYear,
  customerTable,
  fiscalYearOf,
  isReceived,
  openedPeriod,
  paymentsTable,
  periodTable,
  readReceivedFilter,
  receivedQuery,
  type Context,
  type CustomerSums,
  type PaymentRow,
  type PeriodSums,
  type ReceivedFilter,
} from "./rules";

const d = (value: string) => new Decimal(value);
const DEFAULTS = { today: "2026-12-23", yearStart: "2026-07-01", firstYear: "2025-07-01" };
const read = (raw: Record<string, unknown>) => readReceivedFilter(raw, DEFAULTS);
const context: Context = { currency: "PKR", branch: null, takenBack: { count: 0, amount: d("0") }, refunded: d("0"), refundsHidden: null };
const text = (cell: Cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed(2));
const show = (table: ReportTable) => table.rows.map((row) => row.cells.map(text).join(" | "));
const CUSTOMER = "11111111-1111-4111-8111-111111111111";

describe("the filter", () => {
  it("opens each view with a period of its own", () => {
    const period = (raw: Record<string, unknown>) => `${read(raw).view} ${read(raw).from} ${read(raw).to}`;
    expect(period({})).toBe("day 2026-12-01 2026-12-23");
    expect(period({ view: "month" })).toBe("month 2026-07-01 2026-12-23");
    expect(period({ view: "year" })).toBe("year 2025-07-01 2026-12-23");
    expect(period({ view: "customer" })).toBe("customer 2026-12-01 2026-12-23");
    expect(period({ view: "week", from: "2026-13-01" })).toBe("day 2026-12-01 2026-12-23");
    // The wrong way round.
    expect(period({ from: "2026-12-10", to: "2026-12-05" })).toBe("day 2026-12-05 2026-12-05");
  });

  it("drops what is not a branch, a method or a row of the view", () => {
    expect(read({ branch: "main", method: "card", open: "yesterday" })).toMatchObject({ branchId: null, method: null, open: null });
    expect(read({ view: "customer", open: CUSTOMER, method: "cheque", q: "  Khan\n" })).toMatchObject({ open: CUSTOMER, method: "cheque", search: "Khan" });
    expect([read({ view: "day", open: "2026-12-05" }).open, read({ view: "day", open: CUSTOMER }).open]).toEqual(["2026-12-05", null]);
    expect([read({ view: "month", open: "2026-12" }).open, read({ view: "month", open: "2026-13" }).open, read({ view: "month", open: "2026-12-05" }).open]).toEqual(["2026-12", null, null]);
    expect(["2026-07-01", "2026-07-02", "2026-11-01"].map((open) => read({ view: "year", open }).open)).toEqual(["2026-07-01", null, null]);
    // Outside the period asked for.
    expect([read({ view: "day", to: "2026-12-20", open: "2026-12-25" }).open, read({ view: "month", open: "2027-01" }).open]).toEqual([null, null]);
  });

  it("travels in the address and back", () => {
    const filter = read({ view: "month", branch: CUSTOMER, method: "bank", q: "A & B", open: "2026-08" });
    expect(filter.open).toBe("2026-08");
    expect(read(Object.fromEntries(new URLSearchParams(receivedQuery(filter))))).toEqual(filter);
    expect(receivedQuery(filter, { view: "year", from: null, to: null, open: null, branch: null })).toBe("view=year&method=bank&q=A+%26+B");
  });

  it("opens a row's own days, and never days outside the period", () => {
    const opened = (raw: Record<string, unknown>) => Object.values(openedPeriod(read(raw))).join(" ");
    expect(opened({ view: "day", open: "2026-12-05" })).toBe("2026-12-05 2026-12-05");
    expect(opened({ view: "month", open: "2026-08" })).toBe("2026-08-01 2026-08-31");
    expect(opened({ view: "month", from: "2026-08-10", to: "2026-09-02", open: "2026-08" })).toBe("2026-08-10 2026-08-31");
    expect(opened({ view: "year", open: "2025-07-01" })).toBe("2025-07-01 2026-06-30");
    expect(opened({ view: "year", open: "2026-07-01" })).toBe("2026-07-01 2026-12-23");
    expect(opened({ view: "customer", open: CUSTOMER })).toBe("2026-12-01 2026-12-23");
  });
});

describe("fiscal years", () => {
  it("begin in the company's own month", () => {
    expect(["2026-06-30", "2026-07-01", "2026-12-31", "2027-01"].map((day) => fiscalYearOf(day, "2026-07-01"))).toEqual(["2025-07-01", "2026-07-01", "2026-07-01", "2026-07-01"]);
    expect(["2026-01", "2026-12"].map((day) => fiscalYearOf(day, "2025-01-01"))).toEqual(["2026-01-01", "2026-01-01"]);
  });

  it("add up their months", () => {
    const months: PeriodSums[] = [{ key: "2026-06", ...NO_SUMS, payments: 1, cash: d("0.10") }, { key: "2026-07", ...NO_SUMS, payments: 2, cash: d("0.20") }, { key: "2026-08", ...NO_SUMS, payments: 3, cash: d("0.10"), waiting: d("5"), waitingCount: 1 }];
    expect(byFiscalYear(months, "2026-07-01").map((y) => `${y.key} ${y.payments} ${y.cash} ${y.waiting}`)).toEqual(["2025-07-01 1 0.1 0", "2026-07-01 5 0.3 5"]);
  });
});

describe("what counts", () => {
  it("is cash, bank and a cleared cheque; not a cheque in hand or at the bank", () => {
    expect([isReceived({ method: "cash", stage: null }), isReceived({ method: "bank", stage: null }), isReceived({ method: "cheque", stage: "cleared" })]).toEqual([true, true, true]);
    expect([isReceived({ method: "cheque", stage: "received" }), isReceived({ method: "cheque", stage: "deposited" })]).toEqual([false, false]);
  });
});

const day = (key: string, over: Partial<PeriodSums>): PeriodSums => ({ key, ...NO_SUMS, ...over });

describe("the tables", () => {
  const filter: ReceivedFilter = { view: "day", from: "2026-11-01", to: "2026-11-30", branchId: null, method: null, search: "", open: null };
  const days = [day("2026-11-05", { payments: 2, cash: d("700"), bank: d("5000") }), day("2026-11-12", { payments: 1, cleared: d("3000"), waitingCount: 1, waiting: d("2000") }), day("2026-11-25", {})];

  it("show the newest day first, keep uncleared cheques out of the total, and link each day but not the total", () => {
    const { table, keys } = periodTable(days, filter, { ...context, takenBack: { count: 1, amount: d("8000") } });
    expect(show(table)).toEqual(["12-11-2026 | 1 |  |  | 3000.00 | 3000.00 | 2000.00", "05-11-2026 | 2 | 700.00 | 5000.00 |  | 5700.00 | ", "Total | 3 | 700.00 | 5000.00 | 3000.00 | 8700.00 | 2000.00"]);
    expect(keys).toEqual(["2026-11-12", "2026-11-05", null]);
    expect(table.notes[0]).toBe(COUNTING_RULE);
    expect(table.notes[1]).toBe("Not counted in this period: 1 receipt that was cancelled or whose cheque bounced, for 8,000.00.");
    expect(table.notes.join(" ")).toContain("Every receipt is recorded in the currency of the books (PKR), so nothing here is converted.");
  });

  it("state money paid back under the total, without taking it off, or say why it is not shown", () => {
    const paidBack = periodTable(days, filter, { ...context, refunded: d("100") });
    expect(show(paidBack.table).slice(-2)).toEqual(["Total | 3 | 700.00 | 5000.00 | 3000.00 | 8700.00 | 2000.00", "Paid back to customers (not taken off) |  |  |  |  | 100.00 | "]);
    expect(paidBack.keys.at(-1)).toBeNull();
    const hidden = (why: "role" | "branch") => periodTable(days, filter, { ...context, refunded: null, refundsHidden: why }).table.notes.join(" ");
    expect(hidden("role")).toContain("is not shown to you");
    expect(hidden("branch")).toContain("not shown for one branch");
  });

  it("list customers by what they paid, the largest first", () => {
    const customer = (name: string, over: Partial<CustomerSums>): CustomerSums => ({ customerId: name, code: null, name, lastPaid: null, ...NO_SUMS, ...over });
    const rows = [customer("Only a cheque", { waitingCount: 1, waiting: d("50") }), customer("Small", { payments: 1, cash: d("9"), lastPaid: "2026-11-02", code: "C-9" }), customer("Large", { payments: 1, bank: d("10"), lastPaid: "2026-11-03" }), customer("Bounced", {})];
    const { table, keys, column } = customerTable(rows, { ...filter, view: "customer" }, context);
    expect(show(table)).toEqual([" | Large | 1 | 10.00 | 03-11-2026 | ", "C-9 | Small | 1 | 9.00 | 02-11-2026 | ", " | Only a cheque | 0 | 0.00 |  | 50.00", "Total |  | 2 | 19.00 |  | 50.00"]);
    expect([keys, column]).toEqual([["Large", "Small", "Only a cheque", null], 1]);
    // Only the largest listed: the total is still everyone's.
    const short = customerTable(rows, { ...filter, view: "customer" }, context, 1);
    expect(show(short.table)).toEqual([" | Large | 1 | 10.00 | 03-11-2026 | ", "Total |  | 2 | 19.00 |  | 50.00"]);
    expect(short.table.notes[0]).toContain("The largest 1 of 3 customers are listed.");
  });

  it("list the payments of an opened row, and say so when only the newest are listed", () => {
    const payment = (over: Partial<PaymentRow>): PaymentRow => ({ id: "r1", date: "2026-11-12", number: "RC-2627-00004", customer: "=Bilal", method: "cheque", stage: "cleared", chequeNumber: "77", chequeBank: "HBL", reference: null, amount: d("3000"), ...over });
    const rows = [payment({}), payment({ id: "r2", number: "RC-2627-00003", stage: "received", amount: d("2000"), reference: "slip 5" })];
    const sums = { ...NO_SUMS, payments: 1, cleared: d("3000"), waitingCount: 1, waiting: d("2000") };
    const whole = paymentsTable(rows, sums, { ...filter, open: "2026-11-12" }, null, context);
    expect(whole.table.title).toBe("Payments received on 12-11-2026");
    expect(show(whole.table)).toEqual(["12-11-2026 | RC-2627-00004 | =Bilal | Cheque, cleared | 77, HBL | 3000.00 | ", "12-11-2026 | RC-2627-00003 | =Bilal | Cheque, in hand | 77, HBL, slip 5 |  | 2000.00", "Total | 1 received |  |  |  | 3000.00 | 2000.00"]);
    expect(whole.table.notes.join(" ")).not.toContain("are listed");
    expect(tableToCsv(whole.table, "Co")).toContain("'=Bilal");
    const short = paymentsTable(rows.slice(0, 1), sums, { ...filter, view: "customer", open: CUSTOMER }, "Bilal (C-2)", context);
    expect(short.table.title).toBe("Payments received from Bilal (C-2)");
    expect(short.table.columns.map((c) => c.label)).not.toContain("Customer");
    expect(show(short.table).at(-1)).toBe("Total | 1 received |  |  | 3000.00 | 2000.00");
    expect(short.table.notes[0]).toContain("The newest 1 of 2 payments are listed.");
  });

  it("say in words what was asked for", () => {
    expect(periodTable([], { ...filter, method: "cash", search: "khan" }, { ...context, branch: "Main" }).table.period).toBe('01-11-2026 to 30-11-2026, Main, cash only, customers matching "khan"');
  });
});
