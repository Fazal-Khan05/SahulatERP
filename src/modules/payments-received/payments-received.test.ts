import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { cancelCustomerRefund, recordCustomerRefund } from "@/modules/customer-refunds/commands";
import { addAccount, seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import { bounceCheque, cancelReceipt, clearCheque, depositCheque, postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import type { Cell, ReportTable } from "@/modules/reports/rules";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { getPaymentsReceived, loadReceivedFilter } from "./queries";
import { readReceivedFilter } from "./rules";

// Payments received against a real database, through the app's own path: cash, bank and cheques
// at every stage, a bounce before and after clearing, a cancellation dated in a later month, a
// draft, two branches and one receipt of the whole company, two fiscal years, and refunds. Every
// grouping is set beside the journals, worked out below without reading a receipt. Skipped
// without the database URLs.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-payments-received-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "recovery_officer", "sales_manager", "salesperson", "warehouse_manager"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const northOfficer = randomUUID();
const northAccountant = randomUUID();
const ownerB = randomUUID();
const mainBranch = randomUUID();
const northBranch = randomUUID();
const ctx = (userId: string, tenantId: string, role: TenantContext["role"], branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@payments-received.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<(typeof roles)[number], TenantContext>;
const north = ctx(northOfficer, tenantA, "recovery_officer", [northBranch]);
const northBooks = ctx(northAccountant, tenantA, "accountant", [northBranch]);
const otherOwner = ctx(ownerB, tenantB, "owner");
const DEFAULTS = { today: "2026-12-20", yearStart: "2026-07-01", firstYear: "2025-07-01" };
const ALL = { from: "2025-07-01", to: "2026-12-20" };
const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };

let admin: AdminSql;
let cash: string;
let bank: string;
let khan: string;
let bilal: string;
let garage: string;

const report = (who: TenantContext, raw: Record<string, string>, limit: number | null = null) => getPaymentsReceived(who, readReceivedFilter(raw, DEFAULTS), limit);
const text = (cell: Cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed(2));
const shown = (table: ReportTable) => table.rows.map((row) => row.cells.map(text).join(" | "));

type Raw = { date: string; customer: string; amount: string; branch?: string; charges?: string; cheque?: string };
async function receive(method: "cash" | "bank" | "cheque", raw: Raw, post = true): Promise<string> {
  const cheque = method === "cheque" ? { chequeNumber: raw.cheque, chequeBank: "HBL", chequeDate: raw.date } : {};
  const { id } = await saveReceiptDraft(as.owner, null, {
    date: raw.date, customerId: raw.customer, method, accountId: method === "cash" ? cash : method === "bank" ? bank : "", amount: raw.amount, bankCharges: raw.charges ?? "", reference: method === "bank" ? "TT-1" : "", branchId: raw.branch ?? "", allocations: [], ...cheque,
  });
  if (post) await postReceipt(as.owner, id);
  return id;
}
async function clear(id: string, deposited: string, cleared: string) {
  await depositCheque(as.owner, id, { accountId: bank, date: deposited });
  await clearCheque(as.owner, id, { date: cleared, bankCharges: "" });
}

/**
 * What the books say came in, from the journals alone: what each receipt's journal, not reversed
 * since, took off what customers owe or added to their advances. Money is in when it went to cash
 * or a bank, or when a cheque's clearance was posted after it.
 */
async function books(group: "day" | "month" | "year" | "customer", period: { from: string; to: string }, branch: string | null = null): Promise<Record<string, string>> {
  const rows = await admin<{ key: string; received: string; waiting: string }[]>`
    select case ${group} when 'day' then to_char(j.journal_date, 'DD-MM-YYYY') when 'month' then to_char(j.journal_date, 'FMMonth YYYY')
        when 'year' then case when extract(month from j.journal_date) >= 7 then to_char(j.journal_date, 'YYYY') || '-' || to_char(j.journal_date + interval '1 year', 'YY') else to_char(j.journal_date - interval '1 year', 'YYYY') || '-' || to_char(j.journal_date, 'YY') end
        else (select c.name from public.customers c where c.id = l.customer_id) end as key,
      coalesce(sum(l.credit) filter (where not held.cheque or held.cleared), 0)::numeric(20,2)::text as received,
      coalesce(sum(l.credit) filter (where held.cheque and not held.cleared), 0)::numeric(20,2)::text as waiting
    from public.journals j
    join public.journal_lines l on l.journal_id = j.id
    join public.accounts a on a.id = l.account_id and a.control_type in ('ar', 'customer_advances')
    cross join lateral (select
      exists (select 1 from public.journal_lines h join public.accounts ha on ha.id = h.account_id where h.journal_id = j.id and ha.control_type = 'cheques_in_hand') as cheque,
      exists (select 1 from public.journals c where c.source_type = 'cheque_clearance' and c.source_id = j.source_id) as cleared) held
    where j.tenant_id = ${tenantA} and j.source_type = 'receipt' and j.journal_date between ${period.from} and ${period.to}
      and (${branch}::uuid is null or j.branch_id = ${branch})
      and not exists (select 1 from public.journals r where r.reverses_journal_id = j.id)
    group by 1`;
  return Object.fromEntries(rows.map((row) => [row.key, `${row.received} ${row.waiting}`]));
}
/** The same two figures for each row of a report, by the row's label. */
function figures(table: ReportTable, view: string): Record<string, string> {
  const [label, got, waiting] = view === "customer" ? [1, 3, 5] : [0, 5, 6];
  return Object.fromEntries(table.rows.filter((row) => row.kind === "line").map((row) => [text(row.cells[label]), `${text(row.cells[got])} ${text(row.cells[waiting]) || "0.00"}`]));
}

describe.skipIf(!hasDb)("payments received", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${mainBranch}, ${tenantA}, 'Main', ${userIds.owner}), (${northBranch}, ${tenantA}, 'North', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: northOfficer, email: north.email, role: "recovery_officer", branch_ids: [northBranch], created_by: userIds.owner },
      { tenant_id: tenantA, user_id: northAccountant, email: northBooks.email, role: "accountant", branch_ids: [northBranch], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: otherOwner.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenantA}, false, 'trading', ${userIds.owner})`;
    await setBaseCurrency(as.owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(as.owner, "trading");
    await openFiscalYear(as.owner, { month: "7", year: "2025" });
    await openFiscalYear(as.owner, { month: "7", year: "2026" });
    const account = async (code: string) => (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = ${code}`)[0].id;
    cash = await account("1111");
    bank = (await addAccount(as.owner, { parentId: await account("1120"), name: "HBL current account", code: "", kind: "account" })).id;
    khan = (await createParty(as.owner, "customer", { name: "Khan Autos", code: "C-001" })).id;
    bilal = (await createParty(as.owner, "customer", { name: "Bilal Traders", code: "C-002" })).id;
    garage = (await createParty(as.owner, "customer", { name: "City Garage", code: "C-003" })).id;

    await receive("cash", { date: "2026-06-20", customer: khan, amount: "500", branch: mainBranch }); // the year before
    await receive("cash", { date: "2026-08-10", customer: khan, amount: "1000.25", branch: mainBranch });
    await receive("bank", { date: "2026-11-05", customer: khan, amount: "5000", charges: "50", branch: mainBranch });
    await receive("cash", { date: "2026-11-05", customer: bilal, amount: "700", branch: northBranch });
    await clear(await receive("cheque", { date: "2026-11-12", customer: bilal, amount: "3000", branch: northBranch, cheque: "1001" }), "2026-11-13", "2026-12-01");
    await receive("cheque", { date: "2026-11-12", customer: khan, amount: "2000", branch: mainBranch, cheque: "1002" }); // in hand
    await depositCheque(as.owner, await receive("cheque", { date: "2026-11-20", customer: khan, amount: "900", branch: mainBranch, cheque: "1003" }), { accountId: bank, date: "2026-11-21" });
    await bounceCheque(as.owner, await receive("cheque", { date: "2026-11-21", customer: khan, amount: "400", branch: mainBranch, cheque: "1004" }), { date: "2026-11-23", reason: "No funds" });
    const late = await receive("cheque", { date: "2026-11-22", customer: bilal, amount: "600", branch: northBranch, cheque: "1005" });
    await clear(late, "2026-11-23", "2026-11-24");
    await bounceCheque(as.owner, late, { date: "2026-12-02", reason: "Returned by the bank after clearing" });
    // Cancelled in the month after: November is not left holding it.
    await cancelReceipt(as.owner, await receive("cash", { date: "2026-11-25", customer: khan, amount: "8000", branch: mainBranch }), { date: "2026-12-02", reason: "Entered twice" });
    await receive("cash", { date: "2026-12-03", customer: garage, amount: "250" }); // names no branch
    await receive("cash", { date: "2026-12-04", customer: khan, amount: "9999", branch: mainBranch }, false); // a draft
    await recordCustomerRefund(as.owner, { customerId: khan, date: "2026-12-05", accountId: cash, amount: "100", reference: "", memo: "" });
    const wrong = await recordCustomerRefund(as.owner, { customerId: khan, date: "2026-12-05", accountId: bank, amount: "50", reference: "", memo: "" });
    await cancelCustomerRefund(as.owner, wrong.id, { date: "2026-12-06", reason: "Entered by mistake" });
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("adds up a month day by day: a bounce, a cancellation and a draft are in no figure, and uncleared cheques are on their own", async () => {
    const { table, keys } = await report(as.owner, { view: "day", ...NOVEMBER });
    expect(shown(table)).toEqual([
      "20-11-2026 | 0 |  |  |  | 0.00 | 900.00",
      "12-11-2026 | 1 |  |  | 3000.00 | 3000.00 | 2000.00",
      "05-11-2026 | 2 | 700.00 | 5000.00 |  | 5700.00 | ",
      "Total | 3 | 700.00 | 5000.00 | 3000.00 | 8700.00 | 2900.00",
    ]);
    expect(keys).toEqual(["2026-11-20", "2026-11-12", "2026-11-05", null]);
    expect(table.notes.join(" ")).toContain("3 receipts that were cancelled or whose cheque bounced, for 9,000.00");
  });

  it("adds up fiscal years, and states the money paid back without taking it off", async () => {
    const { table } = await report(as.auditor, { view: "year", ...ALL });
    expect(shown(table)).toEqual([
      "2026-27 | 5 | 1950.25 | 5000.00 | 3000.00 | 9950.25 | 2900.00",
      "2025-26 | 1 | 500.00 |  |  | 500.00 | ",
      "Total | 6 | 2450.25 | 5000.00 | 3000.00 | 10450.25 | 2900.00",
      "Paid back to customers (not taken off) |  |  |  |  | 100.00 | ",
    ]);
  });

  it("adds up by customer, the largest first, with the last payment", async () => {
    const { table } = await report(as.recovery_officer, { view: "customer", ...ALL });
    expect(shown(table)).toEqual([
      "C-001 | Khan Autos | 3 | 6500.25 | 05-11-2026 | 2900.00",
      "C-002 | Bilal Traders | 2 | 3700.00 | 12-11-2026 | ",
      "C-003 | City Garage | 1 | 250.00 | 03-12-2026 | ",
      "Total |  | 6 | 10450.25 |  | 2900.00",
    ]);
    // A recovery officer reads no refunds, and is told that some may exist.
    expect(table.notes.join(" ")).toContain("is not shown to you");
  });

  it("agrees with the journals for every grouping, for the company and for one branch", async () => {
    for (const view of ["day", "month", "year", "customer"] as const) {
      for (const [period, name] of [[ALL, "everything"], [NOVEMBER, "November"]] as const) {
        const found = figures((await report(as.accountant, { view, ...period })).table, view);
        expect(Object.keys(found).length, `${view}, ${name}`).toBeGreaterThan(0);
        expect(found, `${view}, ${name}`).toEqual(await books(view, period));
      }
      const inBooks = await books(view, ALL, northBranch);
      expect(figures((await report(as.accountant, { view, ...ALL, branch: northBranch })).table, view), `${view}, one branch chosen`).toEqual(inBooks);
      // A member limited to that branch, asking for everything, is shown the same and nothing more.
      for (const member of [north, northBooks]) expect(figures((await report(member, { view, ...ALL })).table, view), `${view}, a ${member.role} of one branch`).toEqual(inBooks);
    }
    expect(await books("month", ALL, northBranch)).toEqual({ "November 2026": "3700.00 0.00" });
  });

  it("opens every row on the payments that make it up", async () => {
    for (const view of ["day", "month", "year", "customer"] as const) {
      const whole = await report(as.owner, { view, ...ALL });
      for (const [at, key] of whole.keys.entries()) {
        if (key === null) continue;
        const { table, keys, sums } = await report(as.owner, { view, ...ALL, open: key });
        const lines = table.rows.filter((row) => row.kind === "line");
        const add = (column: number) => lines.reduce((total, row) => total.plus(text(row.cells[column]) || 0), new Decimal(0)).toFixed(2);
        const last = table.columns.length - 1;
        const row = Object.values(figures({ ...whole.table, rows: [whole.table.rows[at]] }, view))[0];
        expect(`${add(last - 1)} ${add(last)}`, `${view} ${key}`).toBe(row);
        expect(lines.length).toBe(sums.payments + sums.waitingCount);
        expect(keys.filter((id) => id !== null).length).toBe(lines.length);
      }
    }
    const { table } = await report(as.owner, { view: "customer", ...NOVEMBER, open: khan });
    expect(table.title).toBe("Payments received from Khan Autos (C-001)");
    expect(shown(table).map((line) => line.replace(/RC-\d{4}-\d{5}/, "RC"))).toEqual([
      "20-11-2026 | RC | Cheque, deposited | 1003, HBL |  | 900.00",
      "12-11-2026 | RC | Cheque, in hand | 1002, HBL |  | 2000.00",
      "05-11-2026 | RC | Bank | TT-1 | 5000.00 | ",
      "Total | 1 received |  |  | 5000.00 | 2900.00",
    ]);
    // A screen lists the newest few; the totals are still of all of them.
    const short = await report(as.owner, { view: "customer", ...NOVEMBER, open: khan }, 1);
    expect(shown(short.table).at(-1)).toBe("Total | 1 received |  |  | 5000.00 | 2900.00");
    expect(short.table.notes[0]).toContain("The newest 1 of 3 payments are listed.");
  });

  it("filters by method and by customer", async () => {
    const total = async (raw: Record<string, string>) => shown((await report(as.owner, { view: "month", ...ALL, ...raw })).table).find((line) => line.startsWith("Total"));
    expect(await total({ method: "cash" })).toBe("Total | 4 | 2450.25 |  |  | 2450.25 | ");
    expect(await total({ method: "cheque" })).toBe("Total | 1 |  |  | 3000.00 | 3000.00 | 2900.00");
    expect(await total({ q: "bilal" })).toBe("Total | 2 | 700.00 |  | 3000.00 | 3700.00 | ");
    expect(await total({ q: "c-003" })).toBe("Total | 1 | 250.00 |  |  | 250.00 | ");
    // What is typed is looked for as it stands, never as a pattern.
    expect(await total({ q: "%" })).toBe("Total | 0 |  |  |  | 0.00 | ");
    const paidBack = async (raw: Record<string, string>) => (await report(as.owner, { view: "month", ...ALL, ...raw })).table.rows.some((row) => text(row.cells[0]).startsWith("Paid back"));
    expect([await paidBack({}), await paidBack({ method: "cash" }), await paidBack({ method: "bank" }), await paidBack({ q: "khan" }), await paidBack({ q: "bilal" })]).toEqual([true, true, true, true, false]);
    // Refunds belong to the whole company.
    const one = (await report(as.owner, { view: "month", ...ALL, branch: mainBranch })).table;
    expect(one.rows.some((row) => text(row.cells[0]).startsWith("Paid back"))).toBe(false);
    expect(one.notes.join(" ")).toContain("not shown for one branch");
    expect(one.period).toBe("01-07-2025 to 20-12-2026, Main");
  });

  it("refuses who reads no receipts, and shows a member nothing of another branch or company", async () => {
    for (const role of ["sales_manager", "salesperson", "warehouse_manager"] as const) await expect(report(as[role], { view: "day" }), role).rejects.toThrow("Your role does not include receipts.");
    // Asking for another branch by its address falls back to the member's own; the database would show nothing for it.
    expect((await loadReceivedFilter(north, { branch: mainBranch })).branchId).toBeNull();
    expect((await report(north, { view: "day", ...ALL, branch: mainBranch })).keys).toEqual([null]);
    const seen = (await report(north, { view: "customer", ...ALL, open: khan })).table;
    expect(shown(seen)).toEqual(["Total |  |  |  | 0.00 | "]);
    // Every copy says it is one branch's money, not the company's.
    expect((await report(north, { view: "day", ...ALL })).table.period).toBe("01-07-2025 to 20-12-2026, North");
    expect((await report(north, { view: "day", ...ALL })).table.notes.join(" ")).toContain("names no branch is counted only for the whole company");
    // A branch of no company, or of another, is not asked for.
    expect((await loadReceivedFilter(as.owner, { branch: randomUUID() })).branchId).toBeNull();
    expect((await loadReceivedFilter(as.owner, { branch: mainBranch })).branchId).toBe(mainBranch);
    expect((await loadReceivedFilter(otherOwner, { branch: mainBranch })).branchId).toBeNull();
    // Nor how many of the other branch's were taken back.
    expect((await report(north, { view: "day", ...ALL })).table.notes.join(" ")).toContain("1 receipt that was cancelled or whose cheque bounced, for 600.00");
    expect((await report(otherOwner, { view: "day", ...ALL })).keys).toEqual([null]);
    await expect(report(otherOwner, { view: "customer", ...ALL, open: khan })).rejects.toThrow("That customer is not in this company.");
  });

  it("opens each view on the company's own years", async () => {
    const day = await loadReceivedFilter(as.recovery_officer, {});
    expect(day.from).toBe(`${day.to.slice(0, 7)}-01`);
    expect((await loadReceivedFilter(as.owner, { view: "year" })).from).toBe("2025-07-01");
    expect((await loadReceivedFilter(as.owner, { view: "month" })).from.slice(4)).toBe("-07-01");
  });
});
