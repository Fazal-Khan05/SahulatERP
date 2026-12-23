import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import type { Cell, ReportTable } from "@/modules/reports/rules";
import { addUp, barsOf, buyersTable, chartTicks, cutLabel, cutOf, listFilterQuery, netOf, periodsTable, productFilterQuery, productsTable, readListFilter, readProductFilter, shortCutLabel, usualPeriod, type DaySold, type ProductFilter, type ProductSummary } from "./rules";

const d = (value: string | number) => new Decimal(value);
const PEN = "11111111-1111-4111-8111-111111111111";
const dates = { yearStart: "2026-07-01", today: "2026-12-20" };
const filter: ProductFilter = { itemId: PEN, by: "daily", view: "sales", from: "2026-11-01", to: "2026-11-05", branchId: null };
const day = (date: string, counter: number, bulk: number, returned: number, amount: number): DaySold => ({ date, counter: d(counter), bulk: d(bulk), returned: d(returned), amount: d(amount) });
const text = (cell: Cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed(2));
const show = (table: ReportTable) => table.rows.map((row) => row.cells.map(text).join(" | "));
const summary = (over: Partial<ProductSummary> = {}): ProductSummary => ({
  product: { id: PEN, code: "PEN-1", name: "Ball pen", unit: "pc" },
  filter,
  yearStart: dates.yearStart,
  periods: addUp([day("2026-11-02", 3, 24, 0, 540), day("2026-11-04", 0, 0, 4, -80)], "daily", dates.yearStart),
  buyers: { view: "sales", rows: [], found: 0 },
  ...over,
});

describe("the filter", () => {
  it("shows the last 30 days, 12 months or 5 fiscal years when no dates are given", () => {
    expect(usualPeriod("daily", dates)).toEqual({ from: "2026-11-21", to: "2026-12-20" });
    expect(usualPeriod("monthly", dates)).toEqual({ from: "2026-01-01", to: "2026-12-20" });
    expect(usualPeriod("monthly", { ...dates, today: "2027-03-31" }).from).toBe("2026-04-01");
    expect(usualPeriod("yearly", dates)).toEqual({ from: "2022-07-01", to: "2026-12-20" });
  });

  it("reads the product, the cut and the view, and drops what it does not know", () => {
    expect(readProductFilter({}, dates)).toBeNull();
    expect(readProductFilter({ item: "nope" }, dates)).toBeNull();
    expect(readProductFilter({ item: PEN, by: "hourly", view: "x", branch: "y" }, dates)).toEqual({ itemId: PEN, by: "daily", view: "sales", from: "2026-11-21", to: "2026-12-20", branchId: null });
    const asked = readProductFilter({ item: PEN, by: "monthly", view: "customers", from: "2026-08-01", to: "2026-09-30" }, dates)!;
    expect(asked).toEqual({ itemId: PEN, by: "monthly", view: "customers", from: "2026-08-01", to: "2026-09-30", branchId: null });
    expect(readProductFilter(Object.fromEntries(new URLSearchParams(productFilterQuery(asked))), dates)).toEqual(asked);
  });

  it("sorts the list by the year's quantity unless asked otherwise", () => {
    expect(readListFilter({})).toEqual({ branchId: null, sort: "year", descending: true });
    expect(readListFilter({ sort: "name" })).toEqual({ branchId: null, sort: "name", descending: false });
    expect(readListFilter({ sort: "today; drop", order: "asc" })).toEqual({ branchId: null, sort: "year", descending: false });
    expect(listFilterQuery({ branchId: null, sort: "today", descending: true }, { order: "asc" })).toBe("sort=today&order=asc");
  });
});

describe("days, months and years", () => {
  it("puts a day in its month and in the fiscal year it falls in", () => {
    expect([cutOf("2026-06-30", "yearly", "2026-07-01"), cutOf("2026-07-01", "yearly", "2026-07-01"), cutOf("2027-06-30", "yearly", "2026-07-01")]).toEqual(["2025", "2026", "2026"]);
    expect(cutOf("2026-03-01", "yearly", "2026-01-01")).toBe("2026");
    expect(cutOf("2026-03-09", "monthly", "2026-07-01")).toBe("2026-03");
    expect([cutLabel("2026", "yearly", "2026-07-01"), cutLabel("2099", "yearly", "2026-07-01"), cutLabel("2026", "yearly", "2026-01-01"), cutLabel("2026-11", "monthly", ""), cutLabel("2026-11-05", "daily", "")]).toEqual(["2026-27", "2099-00", "2026", "November 2026", "05-11-2026"]);
    expect([shortCutLabel("2026-11", "monthly", ""), shortCutLabel("2026-11-05", "daily", "")]).toEqual(["Nov 26", "05-11"]);
  });

  it("adds the days up without losing any", () => {
    const days = [day("2026-06-30", 1, 0, 0, 10), day("2026-07-01", 0, 5, 0, 50), day("2026-07-31", 2, 0, 1, 10), day("2026-08-02", 0, 0, 2, -20)];
    const net = (by: "daily" | "monthly" | "yearly") => addUp(days, by, "2026-07-01").map((row) => `${row.key}: ${netOf(row)} for ${row.amount}`);
    expect(net("monthly")).toEqual(["2026-06: 1 for 10", "2026-07: 6 for 60", "2026-08: -2 for -20"]);
    expect(net("yearly")).toEqual(["2025: 1 for 10", "2026: 4 for 40"]);
  });
});

describe("the tables", () => {
  it("show counter and bulk apart, less what came back, newest first, with a total", () => {
    const table = periodsTable(summary(), "page");
    expect(table.columns.map((c) => c.label)).toEqual(["Day", "Sold (pc)", "Counter sale", "Bulk order", "Returned", "Net (pc)", "Net sales"]);
    expect(show(table)).toEqual(["04-11-2026 | 0 | 0 | 0 | 4 | -4 | -80.00", "02-11-2026 | 27 | 3 | 24 | 0 | 27 | 540.00", "Total | 27 | 3 | 24 | 4 | 23 | 460.00"]);
    expect(periodsTable(summary(), "file").rows[1].cells[1]).toEqual(d(27));
  });

  it("list each sale with its rate, and say when some are left out", () => {
    const rows = [
      { documentId: "b", kind: "credit_note" as const, number: "CN-1", date: "2026-11-04", customer: "Khan Traders", counter: false, quantity: d(-4), amount: d(-80), salesperson: "Ali" },
      { documentId: "a", kind: "invoice" as const, number: "SI-1", date: "2026-11-02", customer: "Walk-in customer", counter: true, quantity: d(3), amount: d(60), salesperson: "Ali" },
    ];
    const table = buyersTable(summary({ buyers: { view: "sales", rows, found: 3 } }), "page");
    expect(show(table)).toEqual(["04-11-2026 | CN-1 | Khan Traders | Return (bulk order) | -4 | 20.00 | -80.00 | Ali", "02-11-2026 | SI-1 | Walk-in customer | Counter sale | 3 | 20.00 | 60.00 | Ali", "Total |  |  |  | 23 |  | 460.00 | "]);
    expect(table.notes[0]).toContain("Showing the first 2 of 3 sales and returns.");
  });

  it("list each customer, and one who only returned has no last purchase", () => {
    const table = buyersTable(summary({ buyers: { view: "customers", found: 2, times: 2, rows: [{ customer: "Khan Traders (C-1)", times: 2, quantity: d(27), amount: d(540), last: "2026-11-02" }, { customer: "Bilal", times: 0, quantity: d(-4), amount: d(-80), last: null }] } }), "page");
    expect(show(table)).toEqual(["Khan Traders (C-1) | 2 | 27 | 540.00 | 02-11-2026", "Bilal | 0 | -4 | -80.00 | ", "Total | 2 | 23 | 460.00 | "]);
    expect(table.notes).toHaveLength(1);
  });

  it("list every product in its own unit", () => {
    const table = productsTable([{ id: PEN, code: "PEN-1", name: "Ball pen", unit: "pc", today: d(0), month: d("2.5"), year: d(120) }], true, dates, "page");
    expect(show(table)).toEqual(["PEN-1 | Ball pen | pc | 0 | 2.5 | 120"]);
    expect(table.notes[0]).toContain("Showing the first 1.");
  });
});

describe("the chart", () => {
  it("has a bar for every day of the period, with or without a sale, and none when there are too many", () => {
    expect(barsOf(summary())!.map((bar) => `${bar.short} ${bar.net}`)).toEqual(["01-11 0", "02-11 27", "03-11 0", "04-11 -4", "05-11 0"]);
    expect(barsOf(summary({ filter: { ...filter, from: "2020-01-01" } }))).toBeNull();
    expect(barsOf(summary({ filter: { ...filter, by: "monthly", from: "2026-11-15", to: "2027-02-01" }, periods: [] }))!.map((bar) => bar.short)).toEqual(["Nov 26", "Dec 26", "Jan 27", "Feb 27"]);
  });

  it("is ruled at round figures that take in every bar and zero", () => {
    const ticks = (...values: (string | number)[]) => chartTicks(values.map(d)).map((tick) => tick.toFixed());
    expect(ticks(27, 0)).toEqual(["0", "10", "20", "30"]);
    expect(ticks(27, -4)).toEqual(["-10", "0", "10", "20", "30"]);
    expect(ticks("0.3")).toEqual(["0", "0.1", "0.2", "0.3"]);
    expect(ticks(0)).toEqual(["0", "1"]);
    expect(ticks(-12)).toEqual(["-15", "-10", "-5", "0"]);
  });
});
