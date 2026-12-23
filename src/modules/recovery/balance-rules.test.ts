import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import {
  NONE,
  addDays,
  balanceQuery,
  changeRows,
  changeTable,
  dueItemsTable,
  dueTable,
  filterWords,
  monthStart,
  overduePart,
  owingTable,
  owingTotals,
  pickCustomers,
  readBalanceFilter,
  stepsOf,
  type CustomerBalance,
  type DueItem,
} from "./balance-rules";

const D = (value: string | number) => new Decimal(value);
const TODAY = "2026-12-23";
const customer = (name: string, change: Partial<Record<"receivable" | "advances" | "unpaid" | "late", number>> & Partial<Pick<CustomerBalance, "city" | "person">> = {}): CustomerBalance => {
  const { receivable = 0, advances = 0, unpaid = receivable, late = 0, city = null, person = null } = change;
  return { customerId: name.toLowerCase(), code: null, name, phone: null, city, person, receivable: D(receivable), advances: D(advances), unpaid: D(unpaid), late: D(late), paidOn: null, paid: null };
};
const shown = (cells: readonly (string | Decimal | null)[]) => cells.map((cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed(2)));

describe("what is asked for", () => {
  it("starts with who owes what today, this month day by day, or the last twelve months", () => {
    expect(readBalanceFilter({}, TODAY)).toEqual({ view: "owing", on: TODAY, from: "2026-12-01", to: TODAY, shortened: false, by: "day", city: null, personId: null, branchId: null, open: null });
    expect(readBalanceFilter({ view: "change", by: "month" }, TODAY)).toMatchObject({ view: "change", by: "month", from: "2026-01-01", to: TODAY });
  });

  it("takes no day that has not come, turns a period round, and cuts one that is too long", () => {
    expect(readBalanceFilter({ on: "2027-01-05", from: "2027-02-01", to: "2027-03-01" }, TODAY)).toMatchObject({ on: TODAY, from: TODAY, to: TODAY });
    expect(readBalanceFilter({ from: "2026-11-20", to: "2026-11-10" }, TODAY)).toMatchObject({ from: "2026-11-10", to: "2026-11-20" });
    const long = readBalanceFilter({ from: "2020-01-01", to: "2026-12-01" }, TODAY);
    expect(long).toMatchObject({ from: "2025-12-01", shortened: true });
    expect(stepsOf(long.from, long.to, "day")).toHaveLength(366);
    expect(readBalanceFilter({ from: "2020-01-15", by: "month" }, TODAY)).toMatchObject({ from: "2020-01-15", shortened: false });
    expect(readBalanceFilter({ on: "2026-02-30", from: "nonsense" }, TODAY)).toMatchObject({ on: TODAY, from: "2026-12-01" });
  });

  it("drops what is not a filter, and opens a due date only in its own part", () => {
    expect(readBalanceFilter({ view: "constructor", person: "x", branch: "'; drop", city: " ", open: "overdue" }, TODAY)).toMatchObject({ view: "owing", personId: null, branchId: null, city: null, open: null });
    expect(readBalanceFilter({ view: "due", open: "overdue" }, TODAY).open).toBe("overdue");
    expect(readBalanceFilter({ view: "due", open: "2026-12-30" }, TODAY).open).toBe("2026-12-30");
    expect(readBalanceFilter({ view: "due", open: "2026-12-30", by: "month" }, TODAY).open).toBeNull();
    expect(readBalanceFilter({ view: "due", open: "2026-12", by: "month" }, TODAY).open).toBe("2026-12");
    expect(readBalanceFilter({ person: NONE, city: NONE }, TODAY)).toMatchObject({ personId: NONE, city: NONE });
  });

  it("writes an address that reads back as the same filter", () => {
    const filter = readBalanceFilter({ view: "due", on: "2026-11-30", by: "month", city: "Dera Ghazi Khan", open: "2026-12" }, TODAY);
    expect(readBalanceFilter(Object.fromEntries(new URLSearchParams(balanceQuery(filter))), TODAY)).toEqual(filter);
    expect(balanceQuery(filter, { open: null })).not.toContain("open");
  });

  it("counts days and months over the end of a year and through a leap February", () => {
    expect([addDays("2026-12-31", 1), addDays("2028-03-01", -1), monthStart("2026-01-31", -1), monthStart("2026-12-05", 1)]).toEqual(["2027-01-01", "2028-02-29", "2025-12-01", "2027-01-01"]);
    expect(stepsOf("2026-11-29", "2026-12-02", "day")).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
    expect(stepsOf("2026-11-29", "2027-01-02", "month")).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
  });

  it("says in words what the totals are limited to", () => {
    const all = readBalanceFilter({}, TODAY);
    const names = { person: "Sana", branch: "North", ownBranches: false };
    expect(filterWords(all, names)).toBeNull();
    expect(filterWords({ ...all, city: "Lahore", personId: "p", branchId: "b" }, names)).toBe("Totals are only for customers in Lahore, customers of Sana, the branch North");
    expect(filterWords({ ...all, city: NONE, personId: NONE }, { ...names, ownBranches: true })).toBe("Totals are only for customers with no city, customers with no salesperson, your branches");
  });
});

describe("who owes you", () => {
  it("never calls more overdue than the customer owes: money paid ahead covers the oldest first", () => {
    expect(overduePart(customer("A", { receivable: 1000, late: 400 })).toString()).toBe("400");
    // 1,000 unpaid with 400 late, and 300 paid ahead: they owe 700, of which 100 is late.
    expect(overduePart(customer("A", { receivable: 1000, late: 400, advances: 300 })).toString()).toBe("100");
    expect(overduePart(customer("A", { receivable: 1000, late: 400, advances: 500 })).toString()).toBe("0");
    expect(overduePart(customer("A", { receivable: 1000, late: 1000, advances: 1500 })).toString()).toBe("0");
    // Settled twice on a past day: the account holds less than the unpaid invoices.
    expect(overduePart(customer("A", { receivable: 200, unpaid: 1000, late: 1000 })).toString()).toBe("200");
  });

  const rows = [customer("Small", { receivable: 100 }), customer("Ahead", { advances: 250 }), customer("Large", { receivable: 900, late: 500 }), customer("Square"), customer("Mixed", { receivable: 300, advances: 100, late: 300 })];

  it("lists the largest first, and those in credit apart, never taken off the total", () => {
    const totals = owingTotals(rows);
    expect([totals.owed, totals.overdue, totals.credit, totals.net].map(String)).toEqual(["1200", "700", "250", "950"]);
    expect([totals.owing, totals.overdueCustomers, totals.inCredit]).toEqual([3, 2, 1]);
    const { table, links } = owingTable(rows, TODAY, { words: null, branch: false, datedAhead: null, books: { receivable: D(1300), advances: D(350) }, withPerson: false });
    expect(table.rows.map((row) => shown([row.cells[1], row.cells[4], row.cells[5]]).join(" | "))).toEqual([
      "Total owed by 3 customers | 1200.00 | 700.00",
      "Large | 900.00 | 500.00",
      "Mixed | 200.00 | 200.00",
      "Small | 100.00 | ",
      "In credit: 1 customer who paid ahead | 250.00 | ",
      "Ahead | 250.00 | ",
      "Owed, less what is in credit | 950.00 | ",
      "In the books (Trade receivables less Advances from customers) | 950.00 | ",
      "Difference | 0.00 | ",
    ]);
    expect(links.map((link) => link?.id ?? null)).toEqual([null, "large", "mixed", "small", null, "ahead", null, null, null]);
    for (const row of table.rows) expect(row.cells).toHaveLength(table.columns.length);
    // 800 is late on the invoices; 100 of it is covered by what Mixed paid ahead.
    expect(table.notes.some((note) => note.includes("800.00") && note.includes("100.00"))).toBe(true);
    expect(table.notes.some((note) => note.includes("do not agree"))).toBe(false);
  });

  it("shows a difference from the books, and says so", () => {
    const { table } = owingTable(rows, TODAY, { words: null, branch: false, datedAhead: null, books: { receivable: D(1300), advances: D(300) }, withPerson: true });
    expect(shown(table.rows.at(-1)!.cells)).toContain("-50.00");
    expect(table.notes.at(-1)).toContain("do not agree");
    for (const row of table.rows) expect(row.cells).toHaveLength(table.columns.length);
  });

  it("picks the customers of a city and a salesperson, however the city is written", () => {
    const sana = { id: "s", name: "Sana" };
    const some = [customer("A", { city: "Lahore", person: sana }), customer("B", { city: "LAHORE" }), customer("C", { person: sana })];
    const pick = (city: string | null, personId: string | null) => pickCustomers(some, { city, personId }).map((row) => row.name).join("");
    expect([pick(null, null), pick("lahore", null), pick("Lahore", "s"), pick(NONE, null), pick(null, NONE)]).toEqual(["ABC", "AB", "A", "C", "B"]);
  });
});

describe("how it changed", () => {
  const changes = [
    { period: "2026-11-03", kind: "sales_invoice", amount: D(500) },
    { period: "2026-11-03", kind: "receipt", amount: D(-200) },
    { period: "2026-11-05", kind: "bounced", amount: D(200) },
    { period: "2026-11-05", kind: "credit_note", amount: D(-50) },
    { period: "2026-11-05", kind: "something_new", amount: D(7) },
  ];

  it("makes every row add up and start where the one before it ended, quiet days included", () => {
    const rows = changeRows(D(1000), changes, { from: "2026-11-02", to: "2026-11-06", by: "day" });
    expect(rows.map((row) => shown([row.step, row.start, row.sales, row.received, row.other, row.end]).join(" "))).toEqual([
      "2026-11-02 1000.00 0.00 0.00 0.00 1000.00",
      "2026-11-03 1000.00 500.00 -200.00 0.00 1300.00",
      "2026-11-04 1300.00 0.00 0.00 0.00 1300.00",
      "2026-11-05 1300.00 0.00 0.00 157.00 1457.00",
      "2026-11-06 1457.00 0.00 0.00 0.00 1457.00",
    ]);
  });

  it("totals the period and names every return and correction, an unknown kind too", () => {
    const { table } = changeTable(D(1000), changes, { from: "2026-11-02", to: "2026-11-06", by: "day", shortened: false }, { words: null, branch: false, datedAhead: null, books: { receivable: D(1457), advances: D(0) } });
    const from = table.rows.findIndex((row) => row.kind === "grand");
    expect(table.rows.slice(from).map((row) => shown(row.cells).join("|"))).toEqual([
      "The whole period|1000.00|500.00|-200.00|157.00|1457.00",
      "In the books (Trade receivables less Advances from customers)|||||1457.00",
      "Difference|||||0.00",
      "What returns and corrections were|||||",
      "Goods returned (credit notes)||||-50.00|",
      "Cheques that bounced||||200.00|",
      "Other entries||||7.00|",
    ]);
  });

  it("names a month, and the part of it that is counted", () => {
    const labels = (from: string, to: string) => changeTable(D(0), [], { from, to, by: "month", shortened: false }, { words: null, branch: false, datedAhead: null, books: null }).table.rows.filter((row) => row.kind === "line").map((row) => row.cells[0]);
    expect(labels("2026-10-15", "2026-12-23")).toEqual(["October 2026, from 15-10-2026", "November 2026", "December 2026, to 23-12-2026"]);
    expect(labels("2026-12-05", "2026-12-23")).toEqual(["December 2026, from 05-12-2026 to 23-12-2026"]);
    expect(labels("2026-11-01", "2026-11-30")).toEqual(["November 2026"]);
  });
});

describe("what is due", () => {
  it("puts what is late first and apart, and comes back to what customers owe", () => {
    const groups = [
      { key: "2026-12-30", invoices: 2, amount: D(300) },
      { key: "overdue", invoices: 3, amount: D(700) },
      { key: "2026-12-23", invoices: 1, amount: D(50) },
    ];
    const { table, links } = dueTable(groups, { advances: D(200), over: D(100) }, { on: TODAY, by: "day" }, { words: null, branch: false, datedAhead: null, books: { receivable: D(950), advances: D(200) } });
    expect(table.rows.map((row) => shown(row.cells).join("|"))).toEqual([
      "Overdue|3|700.00",
      "Still to come||",
      "23-12-2026, the same day|1|50.00",
      "30-12-2026|2|300.00",
      "Total unpaid invoices|6|1050.00",
      "Set against invoices on that day, and taken back since||-100.00",
      "Trade receivables, in the books||950.00",
      "Difference||0.00",
      "Paid ahead, not yet set against an invoice||-200.00",
      "Owed, less what is in credit||750.00",
    ]);
    expect(links.slice(0, 4).map((link) => link?.id ?? null)).toEqual(["overdue", null, "2026-12-23", "2026-12-30"]);
  });

  it("shows nothing late as nothing, with no way in", () => {
    const { table, links } = dueTable([], { advances: D(0), over: D(0) }, { on: TODAY, by: "month" }, { words: null, branch: false, datedAhead: null, books: null });
    expect(shown(table.rows[0].cells)).toEqual(["Overdue", "0", "0.00"]);
    expect(links.every((link) => link === null)).toBe(true);
  });

  it("lists the invoices under their customers, the largest first, and cuts only the screen", () => {
    const item = (customerId: string, number: string, unpaid: number, dueDate: string, kind: DueItem["kind"] = "invoice"): DueItem => ({ customerId, code: null, customer: customerId, phone: null, kind, id: number, number, date: "2026-11-01", dueDate, total: D(1000), unpaid: D(unpaid) });
    const items = [item("Few", "1", 100, "2026-12-01"), item("Many", "3", 400, "2026-12-20"), item("Many", "2", 300, "2026-12-10", "opening")];
    const { table, links } = dueItemsTable(items, "overdue", { on: TODAY, by: "day" }, null);
    expect(table.rows.map((row) => shown([row.cells[0], row.cells[3], row.cells[5]]).join("|"))).toEqual(["Total: 3 invoices of 2 customers||800.00", "Many||700.00", "2|13|300.00", "3|3|400.00", "Few||100.00", "1|22|100.00"]);
    expect(links.map((link) => link?.to ?? null)).toEqual([null, "customer", null, "invoice", "customer", "invoice"]);
    const cut = dueItemsTable(items, "overdue", { on: TODAY, by: "day" }, null, 2);
    expect(cut.table.rows).toHaveLength(3);
    expect(cut.table.notes[0]).toContain("The total is of all of them");
    expect(shown(cut.table.rows[0].cells)).toContain("800.00");
  });
});
