import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { todayIso } from "@/lib/format";
import { recordWriteOff, undoWriteOff } from "@/modules/bad-debts/commands";
import { postCounterSale } from "@/modules/counter-sales/commands";
import { applyCredit, postCreditNote, saveCreditNoteDraft, startCreditNote } from "@/modules/credit-notes/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { cancelCustomerRefund, recordCustomerRefund } from "@/modules/customer-refunds/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { addAccount, seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { addOpenDocument, postOpening, reverseOpening, startOpening } from "@/modules/opening/commands";
import { createParty } from "@/modules/parties/commands";
import { applyAdvance, bounceCheque, clearCheque, cancelReceipt, depositCheque, postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import type { Cell } from "@/modules/reports/rules";
import { postInvoice, saveInvoiceDraft, saveSalesDraft, startInvoice, submitSalesDocument } from "@/modules/sales/commands";
import { getSalesDocument } from "@/modules/sales/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { seedStock } from "../../../tests/support/stock";
import { getBalanceSummary } from "./balance-queries";
import { NONE, addDays, readBalanceFilter, stepsOf } from "./balance-rules";
import { getCustomerStatement, listCustomerAgeing } from "./queries";

// The balance summary against a real database, through the app's own path. A made-up November is
// posted by the app's own commands and worked out here by hand, day by day; all three parts must say
// the same. Then a December of everything that is taken back again (receipts cancelled, a refund
// cancelled, a write-off undone, credit and advances used later), where on EVERY day, for every
// customer, the three parts are held against the books' own journal lines and the customers'
// statements. Skipped without the database URLs.
//
// November, by hand. The books open on 1 July with 1,500 owed by City Motors, due 25 June.
//    3  Al Noor (Lahore, 15 days' credit) buys 10,000, due the 18th; Bilal (Karachi) buys 6,000 in North, due at once
//    5  Al Noor pays 4,000 of it in cash
//    7  Al Noor gives a cheque of 3,000 for it; it goes to the bank on the 9th and bounces on the 12th
//   10  Bilal pays 8,000: 6,000 for the invoice, 2,000 ahead
//   14  Al Noor sends goods of 1,500 back: a credit note against the invoice
//   16  Bilal is paid 500 of the money paid ahead back
//   20  Al Noor buys 2,000 more, due 5 December
//   25  1,000 of City Motors' old balance is written off
//   28  City Motors (no city on file) buys 700, due at once
// At the end of 30 November: Al Noor owes 10,000 - 4,000 - 1,500 + 2,000 = 6,500, of which 4,500 is late.
// City Motors owes 500 + 700 = 1,200, all late. Bilal is 1,500 in credit.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-balance-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager", "recovery_officer"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const [hamza, sana, northMember, ownerB, main, north, mainStore, northStore] = Array.from({ length: 8 }, () => randomUUID());
const ctx = (userId: string, tenantId: string, role: TenantContext["role"], branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@balance.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<(typeof roles)[number], TenantContext>;
const inNorth = ctx(northMember, tenantA, "accountant", [north]);
const stranger = ctx(ownerB, tenantB, "owner");
/** The page's today in most of these tests, so that their figures never change; `today` is the real one. */
const TODAY = "2026-12-23";
const today = todayIso(new Date());

let admin: AdminSql;
let cash: string;
let bank: string;
let lamp: string;
const who: Record<"noor" | "bilal" | "city" | "daud", string> = { noor: "", bilal: "", city: "", daud: "" };
const invoices: Record<string, string> = {};

/** A posted invoice of so many lamps at 100. With no person named it is an accountant's sale, which is credited to nobody. */
async function sell(customerId: string, date: string, quantity: string, person: string | null, store = mainStore): Promise<string> {
  const seller = person === null ? as.accountant : as.owner;
  const { id: order } = await saveSalesDraft(seller, null, { kind: "order", date, customerId, warehouseId: store, lines: [{ itemId: lamp, quantity, unitId: "", unitPrice: "", discountPercent: "", description: "" }], shares: person ? [{ userId: person, percent: "100" }] : [] });
  await submitSalesDocument(seller, order);
  const { id } = await startInvoice(seller, order);
  const draft = (await getSalesDocument(seller, id))!;
  await saveInvoiceDraft(seller, id, { date, lines: draft.lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
  await postInvoice(seller, id);
  return id;
}
async function receive(customerId: string, date: string, amount: string, pays: [string, string][], cheque?: string, branchId: string | null = null): Promise<string> {
  const how = cheque ? { method: "cheque", chequeNumber: cheque, chequeBank: "Meezan Bank", chequeDate: date } : { method: "cash", accountId: cash };
  const { id } = await saveReceiptDraft(as.accountant, null, { date, customerId, amount, ...how, branchId, allocations: pays.map(([invoice, part]) => ({ kind: "invoice", id: invoice, amount: part })) });
  await postReceipt(as.accountant, id);
  return id;
}
async function giveBack(invoice: string, date: string, quantity: string): Promise<string> {
  const { id } = await startCreditNote(as.accountant, invoice);
  const [line] = await admin<{ id: string }[]>`select id from public.sales_lines where document_id = ${invoice}`;
  await saveCreditNoteDraft(as.accountant, id, { date, lines: [{ sourceLineId: line.id, quantity, damaged: "" }] });
  await postCreditNote(as.accountant, id);
  return id;
}

const summary = (reader: TenantContext, asked: Record<string, string>) => getBalanceSummary(reader, readBalanceFilter(asked, TODAY), { whole: true });
const text = (cells: readonly Cell[]) => cells.map((cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed())).join(" | ");
const tableOf = async (reader: TenantContext, asked: Record<string, string>) => (await summary(reader, asked)).main.table.rows.map((row) => text(row.cells));
const last = (cells: readonly Cell[]) => cells.at(-1) as Decimal;

/** What the books' own lines say the two customer accounts hold at the end of a day, read past every function of the app. */
async function books(date: string, customerId: string | null = null): Promise<{ ar: string; net: string }> {
  const [row] = await admin<{ ar: string; net: string }[]>`
    select coalesce(sum(l.debit - l.credit) filter (where a.code = '1200'), 0)::text as ar, coalesce(sum(l.debit - l.credit), 0)::text as net
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
    where l.tenant_id = ${tenantA} and a.code in ('1200', '2130') and j.journal_date <= ${date} and (${customerId}::uuid is null or l.customer_id = ${customerId}::uuid)`;
  return { ar: new Decimal(row.ar).toFixed(), net: new Decimal(row.net).toFixed() };
}

/** Holds all three parts of one day against the books, and each customer against their statement. */
async function agree(date: string): Promise<void> {
  const held = await books(date);
  const [owing, due] = await Promise.all([summary(as.owner, { on: date }), summary(as.owner, { view: "due", on: date })]);
  expect(owing.totals!.net.toFixed(), `who owes, ${date}`).toBe(held.net);
  const rowOf = (rows: typeof due.main.table.rows, label: string) => rows.find((row) => row.cells.some((cell) => typeof cell === "string" && cell.startsWith(label)));
  expect((rowOf(owing.main.table.rows, "Difference")!.cells as Cell[]).find((cell) => cell instanceof Decimal)?.toString(), `difference, ${date}`).toBe("0");
  const dueRows = due.main.table.rows;
  expect(last((rowOf(dueRows, "Owed, less what is in credit") ?? rowOf(dueRows, "Total unpaid invoices"))!.cells).toFixed(), `what is due, ${date}`).toBe(held.net);
  expect(last(rowOf(dueRows, "Trade receivables, in the books")!.cells).toFixed(), `receivables, ${date}`).toBe(held.ar);
  expect(last(rowOf(dueRows, "Difference")!.cells).toString(), `difference of what is due, ${date}`).toBe("0");
  for (const text of [...owing.main.table.notes, ...due.main.table.notes]) expect(text).not.toContain("do not agree");
  for (const customerId of Object.values(who)) {
    const at = owing.main.links.findIndex((link) => link?.id === customerId);
    const heading = owing.main.table.rows.findIndex((row) => String(row.cells[1]).startsWith("In credit"));
    const shown = at === -1 ? new Decimal(0) : heading !== -1 && at > heading ? (owing.main.table.rows[at].cells[5] as Decimal).neg() : (owing.main.table.rows[at].cells[5] as Decimal);
    const statement = (await getCustomerStatement(as.owner, customerId, { from: "2026-06-01", to: date }))!.statement.closing;
    expect(shown.toFixed(), `${customerId}, ${date}`).toBe(statement.toFixed());
    expect(shown.toFixed()).toBe((await books(date, customerId)).net);
  }
}

/**
 * Holds the branches of one day together: in each, the three parts say the same; and the two
 * branches with the opening balances are the Trade receivables account, so no branch is given what
 * is not its own, and nothing is left out.
 */
async function branchesAgree(date: string, openings: string): Promise<void> {
  let sum = new Decimal(openings);
  for (const branch of [main, north]) {
    const [owing, change, due] = await Promise.all([summary(as.owner, { on: date, branch }), summary(as.owner, { view: "change", from: addDays(date, -20), to: date, branch }), summary(as.owner, { view: "due", on: date, branch })]);
    const net = owing.totals!.net.toFixed();
    const cell = (rows: typeof due.main.table.rows, label: string) => rows.find((row) => row.cells[0] === label);
    expect(last(cell(change.main.table.rows, "The whole period")!.cells).toFixed(), `change, ${date}`).toBe(net);
    expect(last((cell(due.main.table.rows, "Owed, less what is in credit") ?? cell(due.main.table.rows, "Total unpaid invoices"))!.cells).toFixed(), `due, ${date}`).toBe(net);
    // With nothing standing settled twice, what is late there is what is late on its invoices.
    if (!cell(due.main.table.rows, "Set against invoices on that day, and taken back since")) expect(owing.totals!.overdue.toFixed(), `overdue, ${date}`).toBe(last(due.main.table.rows[0].cells).toFixed());
    sum = sum.plus(net);
  }
  expect(sum.toFixed(), `the branches together, ${date}`).toBe((await books(date)).ar);
}

describe.skipIf(!hasDb)("the balance summary", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${main}, ${tenantA}, 'Main', ${userIds.owner}), (${north}, ${tenantA}, 'North', ${userIds.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${mainStore}, ${tenantA}, ${main}, 'Main store', ${userIds.owner}), (${northStore}, ${tenantA}, ${north}, 'North store', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: hamza, email: "hamza@balance.test", role: "salesperson", branch_ids: null, created_by: userIds.owner },
      { tenant_id: tenantA, user_id: sana, email: "sana@balance.test", role: "salesperson", branch_ids: null, created_by: userIds.owner },
      { tenant_id: tenantA, user_id: northMember, email: inNorth.email, role: "accountant", branch_ids: [north], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: stranger.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenantA}, false, 'trading', ${userIds.owner})`;
    await setBaseCurrency(as.owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(as.owner, "trading");
    await openFiscalYear(as.owner, { month: "7", year: "2026" });
    const account = async (code: string) => (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = ${code}`)[0].id;
    cash = await account("1111");
    bank = (await addAccount(as.owner, { parentId: await account("1120"), name: "HBL current account", code: "", kind: "account" })).id;
    lamp = (await createItem(as.owner, { code: "LT-1", name: "Lamp", unit: (await addUnit(as.owner, { code: "pc", name: "Piece" })).id, defaultPrice: "100" })).id;
    who.noor = (await createParty(as.owner, "customer", { name: "Al Noor Traders", code: "C-001", creditDays: "15" })).id;
    who.bilal = (await createParty(as.owner, "customer", { name: "Bilal Autos", code: "C-002" })).id;
    who.city = (await createParty(as.owner, "customer", { name: "City Motors", code: "C-003" })).id;
    who.daud = (await createParty(as.owner, "customer", { name: "Daud Stores", code: "C-004" })).id;
    const by = { created_by: userIds.owner, updated_by: userIds.owner };
    await admin`insert into public.party_addresses ${admin([
      { tenant_id: tenantA, customer_id: who.noor, is_primary: true, line: "Shop 1", city: "Lahore", ...by },
      { tenant_id: tenantA, customer_id: who.bilal, is_primary: true, line: "Shop 2", city: "Karachi", ...by },
      { tenant_id: tenantA, customer_id: who.daud, is_primary: true, line: "Shop 4", city: "lahore ", ...by },
    ])} on conflict do nothing`;
    await admin`insert into public.contacts ${admin([{ tenant_id: tenantA, customer_id: who.noor, name: "Mr Noor", phone: "0300-0000001", is_primary: true, ...by }])} on conflict do nothing`;
    await seedStock(admin, { tenantId: tenantA, warehouseId: mainStore, userId: userIds.owner, itemId: lamp, quantity: "10000", value: "500000" });
    await seedStock(admin, { tenantId: tenantA, warehouseId: northStore, userId: userIds.owner, itemId: lamp, quantity: "10000", value: "500000" });

    await startOpening(as.owner, { date: "2026-07-01" });
    await addOpenDocument(as.owner, "receivable", { party: "C-003", documentNumber: "OLD-9", documentDate: "2026-06-10", dueDate: "2026-06-25", amount: "1500" });
    await postOpening(as.owner);
    invoices.first = await sell(who.noor, "2026-11-03", "100", hamza);
    invoices.north = await sell(who.bilal, "2026-11-03", "60", sana, northStore);
    await receive(who.noor, "2026-11-05", "4000", [[invoices.first, "4000"]]);
    const cheque = await receive(who.noor, "2026-11-07", "3000", [[invoices.first, "3000"]], "552101");
    await depositCheque(as.accountant, cheque, { accountId: bank, date: "2026-11-09" });
    await bounceCheque(as.accountant, cheque, { date: "2026-11-12", reason: "Not enough funds" });
    await receive(who.bilal, "2026-11-10", "8000", [[invoices.north, "6000"]], undefined, north);
    await giveBack(invoices.first, "2026-11-14", "15");
    await recordCustomerRefund(as.owner, { customerId: who.bilal, date: "2026-11-16", accountId: cash, amount: "500", reference: "", memo: "" });
    invoices.second = await sell(who.noor, "2026-11-20", "20", sana);
    const [old] = await admin<{ id: string }[]>`select id from public.opening_balances where tenant_id = ${tenantA} and customer_id = ${who.city}`;
    await recordWriteOff(as.owner, { customerId: who.city, date: "2026-11-25", reason: "Old balance, not agreed", amounts: { [old.id]: "1000" } });
    invoices.city = await sell(who.city, "2026-11-28", "7", null);
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("says who owes what at the end of the month, as worked out by hand and as the books have it", async () => {
    const { main: report, totals } = await summary(as.owner, { on: "2026-11-30" });
    expect(report.table.period).toBe("As at the end of 30-11-2026");
    expect(report.table.rows.map((row) => text(row.cells))).toEqual([
      " | Total owed by 2 customers |  |  |  | 7700 | 5700 |  | ",
      "C-001 | Al Noor Traders | 0300-0000001 | Lahore | sana@balance.test | 6500 | 4500 | 05-11-2026 | 4000",
      "C-003 | City Motors |  |  |  | 1200 | 1200 |  | ",
      " | In credit: 1 customer who paid ahead |  |  |  | 1500 |  |  | ",
      "C-002 | Bilal Autos |  | Karachi | sana@balance.test | 1500 |  | 10-11-2026 | 8000",
      " | Owed, less what is in credit |  |  |  | 6200 |  |  | ",
      " | In the books (Trade receivables less Advances from customers) |  |  |  | 6200 |  |  | ",
      " | Difference |  |  |  | 0 |  |  | ",
    ]);
    expect(await books("2026-11-30")).toEqual({ ar: "7700", net: "6200" });
    expect([totals!.owed, totals!.overdue, totals!.credit, totals!.net].map(String)).toEqual(["7700", "5700", "1500", "6200"]);
    expect(report.links[1]).toEqual({ to: "customer", id: who.noor });
  });

  it("goes back to a day that is past as it stood then: the cheque still counted, nothing later known", async () => {
    // On the 8th the cheque stood: Al Noor owes 3,000, not yet late; Bilal had not paid.
    expect((await tableOf(as.owner, { on: "2026-11-08" })).slice(0, 4)).toEqual([
      " | Total owed by 3 customers |  |  |  | 10500 | 7500 |  | ",
      "C-002 | Bilal Autos |  | Karachi | sana@balance.test | 6000 | 6000 |  | ",
      "C-001 | Al Noor Traders | 0300-0000001 | Lahore | hamza@balance.test | 3000 |  | 07-11-2026 | 3000",
      "C-003 | City Motors |  |  |  | 1500 | 1500 |  | ",
    ]);
    // From the 12th the last payment is the cash before it. Before the books opened there is nothing.
    expect((await tableOf(as.owner, { on: "2026-11-12" })).find((row) => row.includes("Al Noor"))).toBe("C-001 | Al Noor Traders | 0300-0000001 | Lahore | hamza@balance.test | 6000 |  | 05-11-2026 | 4000");
    expect((await tableOf(as.owner, { on: "2026-06-30" }))[0]).toBe(" | Total owed by 0 customers |  |  |  | 0 | 0 |  | ");
  });

  it("shows how the total changed day by day, every row adding up and starting where the last ended", async () => {
    const rows = await tableOf(as.owner, { view: "change", from: "2026-11-01", to: "2026-11-30" });
    expect(rows).toHaveLength(30 + 3 + 5);
    expect(rows.filter((row, at) => at < 30 && row.split(" | ").slice(2, 5).some((cell) => cell !== ""))).toEqual([
      "03-11-2026 | 1500 | 16000 |  |  | 17500",
      "05-11-2026 | 17500 |  | -4000 |  | 13500",
      "07-11-2026 | 13500 |  | -3000 |  | 10500",
      "10-11-2026 | 10500 |  | -8000 |  | 2500",
      "12-11-2026 | 2500 |  |  | 3000 | 5500",
      "14-11-2026 | 5500 |  |  | -1500 | 4000",
      "16-11-2026 | 4000 |  |  | 500 | 4500",
      "20-11-2026 | 4500 | 2000 |  |  | 6500",
      "25-11-2026 | 6500 |  |  | -1000 | 5500",
      "28-11-2026 | 5500 | 700 |  |  | 6200",
    ]);
    expect(rows.slice(30)).toEqual([
      "The whole period | 1500 | 18700 | -15000 | 1000 | 6200",
      "In the books (Trade receivables less Advances from customers) |  |  |  |  | 6200",
      "Difference |  |  |  |  | 0",
      "What returns and corrections were |  |  |  |  | ",
      "Goods returned (credit notes) |  |  |  | -1500 | ",
      "Money paid back to customers |  |  |  | 500 | ",
      "Written off as bad debts |  |  |  | -1000 | ",
      "Cheques that bounced |  |  |  | 3000 | ",
    ]);
    // Every row against the books on its own day, and against the row before it.
    const table = (await summary(as.owner, { view: "change", from: "2026-11-01", to: "2026-11-30" })).main.table.rows.slice(0, 30);
    let before = (await books("2026-10-31")).net;
    for (const [at, day] of stepsOf("2026-11-01", "2026-11-30", "day").entries()) {
      const [, start, sales, received, other, end] = table[at].cells as (Decimal | null)[];
      expect(start!.toFixed(), day).toBe(before);
      expect([sales, received, other].reduce<Decimal>((sum, cell) => sum.plus(cell ?? 0), start!).toFixed(), day).toBe(end!.toFixed());
      expect(end!.toFixed(), day).toBe((await books(day)).net);
      before = end!.toFixed();
    }
  });

  it("shows the same month by month", async () => {
    const rows = await tableOf(as.owner, { view: "change", by: "month", from: "2026-07-01", to: "2026-11-30" });
    expect(rows.slice(0, 8)).toEqual([
      "July 2026 | 0 |  |  | 1500 | 1500",
      "August 2026 | 1500 |  |  |  | 1500",
      "September 2026 | 1500 |  |  |  | 1500",
      "October 2026 | 1500 |  |  |  | 1500",
      "November 2026 | 1500 | 18700 | -15000 | 1000 | 6200",
      "The whole period | 0 | 18700 | -15000 | 2500 | 6200",
      "In the books (Trade receivables less Advances from customers) |  |  |  |  | 6200",
      "Difference |  |  |  |  | 0",
    ]);
    expect(rows).toContain("Opening balances |  |  |  | 1500 | ");
  });

  it("shows what is due, late first, and the invoices behind each date", async () => {
    const asked = { view: "due", on: "2026-11-30" };
    expect(await tableOf(as.owner, asked)).toEqual([
      "Overdue | 3 | 5700",
      "Still to come |  | ",
      "05-12-2026 | 1 | 2000",
      "Total unpaid invoices | 4 | 7700",
      "Trade receivables, in the books |  | 7700",
      "Difference |  | 0",
      "Paid ahead, not yet set against an invoice |  | -1500",
      "Owed, less what is in credit |  | 6200",
    ]);
    expect((await tableOf(as.owner, { ...asked, by: "month" })).slice(0, 3)).toEqual(["Overdue | 3 | 5700", "Still to come |  | ", "December 2026 | 1 | 2000"]);
    const numbers = new Map((await admin<{ id: string; number: string }[]>`select id, number from public.sales_documents where tenant_id = ${tenantA} and kind = 'invoice'`).map((row) => [row.id, row.number]));
    const late = (await summary(as.owner, { ...asked, open: "overdue" })).detail!;
    expect(late.table.rows.map((row) => text(row.cells))).toEqual([
      "Total: 3 invoices of 2 customers |  |  |  |  | 5700",
      "Al Noor Traders (C-001) | 0300-0000001 |  |  |  | 4500",
      `${numbers.get(invoices.first)} | 03-11-2026 | 18-11-2026 | 12 | 10000 | 4500`,
      "City Motors (C-003) |  |  |  |  | 1200",
      "OLD-9 | 10-06-2026 | 25-06-2026 | 158 | 1500 | 500",
      `${numbers.get(invoices.city)} | 28-11-2026 | 28-11-2026 | 2 | 700 | 700`,
    ]);
    expect(late.links[2]).toEqual({ to: "invoice", id: invoices.first });
    expect(late.links[4]).toBeNull();
    for (const [by, open] of [["day", "2026-12-05"], ["month", "2026-12"]]) expect((await summary(as.owner, { ...asked, by, open })).detail!.table.rows.map((row) => last(row.cells).toFixed())).toEqual(["2000", "2000", "2000"]);
    // An invoice due on the day itself is not late yet.
    expect((await tableOf(as.owner, { view: "due", on: "2026-11-28" })).slice(0, 3)).toEqual(["Overdue | 2 | 5000", "Still to come |  | ", "28-11-2026, the same day | 1 | 700"]);
  });

  it("keeps the three parts together under a filter, and says what the totals are for", async () => {
    const lahore = await summary(as.owner, { on: "2026-11-30", city: "Lahore" });
    expect(lahore.main.table.period).toBe("As at the end of 30-11-2026. Totals are only for customers in Lahore.");
    expect(lahore.totals!.net.toFixed()).toBe("6500");
    expect(lahore.main.table.rows.map((row) => row.cells[1])).not.toContain("Difference");
    for (const [filter, net] of [[{ city: "Lahore" }, "6500"], [{ city: NONE }, "1200"], [{ city: "karachi" }, "-1500"], [{ person: sana }, "5000"], [{ person: NONE }, "1200"], [{ person: hamza }, "0"], [{ city: "Quetta" }, "0"]] as [Record<string, string>, string][]) {
      const name = JSON.stringify(filter);
      expect((await summary(as.owner, { on: "2026-11-30", ...filter })).totals!.net.toFixed(), name).toBe(net);
      const change = (await summary(as.owner, { view: "change", from: "2026-11-01", to: "2026-11-30", ...filter })).main.table;
      expect(last(change.rows.find((row) => row.cells[0] === "The whole period")!.cells).toFixed(), name).toBe(net);
      const due = (await summary(as.owner, { view: "due", on: "2026-11-30", ...filter })).main.table.rows;
      expect(last((due.find((row) => row.cells[0] === "Owed, less what is in credit") ?? due.find((row) => row.cells[0] === "Total unpaid invoices"))!.cells).toFixed(), name).toBe(net);
    }
    // North's own invoices: Bilal has paid his in full, so he owes North nothing, whatever he paid ahead to the company.
    const inBranch = await summary(as.owner, { on: "2026-11-30", branch: north });
    expect(inBranch.main.table.period).toContain("Totals are only for the branch North");
    expect([inBranch.totals!.owing, inBranch.totals!.inCredit, inBranch.totals!.net.toFixed()]).toEqual([0, 0, "0"]);
    expect(inBranch.main.table.notes.some((note) => note.startsWith("A branch's figures"))).toBe(true);
    expect((await tableOf(as.owner, { on: "2026-11-05", branch: north }))[1]).toBe("C-002 | Bilal Autos |  | Karachi | sana@balance.test | 6000 | 6000 |  | ");
    expect((await tableOf(as.owner, { view: "change", from: "2026-11-01", to: "2026-11-30", branch: north })).filter((row) => /^(03|10)-11|The whole/.test(row))).toEqual([
      "03-11-2026 | 0 | 6000 |  |  | 6000",
      "10-11-2026 | 6000 |  | -6000 |  | 0",
      "The whole period | 0 | 6000 | -6000 | 0 | 0",
    ]);
    expect((await tableOf(as.owner, { view: "due", on: "2026-11-05", branch: north }))).toEqual(["Overdue | 1 | 6000", "Nothing more to come |  | ", "Total unpaid invoices | 1 | 6000"]);
  });

  it("answers whoever reads Aged receivables, within their branches, and nobody else", async () => {
    for (const reader of [as.accountant, as.auditor, as.sales_manager, as.recovery_officer]) {
      const { totals, main: report } = await summary(reader, { on: "2026-11-30" });
      expect(totals!.net.toFixed(), reader.role).toBe("6200");
      // Set beside the books only for those who read them.
      expect(report.table.rows.some((row) => row.cells[1] === "Difference"), reader.role).toBe(reader.role === "accountant" || reader.role === "auditor");
      expect(report.table.rows[1].cells[2], reader.role).toBe("0300-0000001");
    }
    // A recovery officer does not see the sales team, so there is no salesperson to show or to filter by.
    const officer = await summary(as.recovery_officer, { on: "2026-11-30", person: sana });
    expect(officer.main.table.columns.map((column) => column.label)).not.toContain("Salesperson");
    expect(officer.people).toEqual([]);
    expect(officer.main.table.period).toBe("As at the end of 30-11-2026");
    for (const reader of [as.salesperson, as.warehouse_manager]) {
      for (const view of ["owing", "change", "due"]) await expect(summary(reader, { view }), reader.role).rejects.toThrow("Your role does not include recovery.");
      for (const call of [sql`app.customer_balances_as_at('2026-11-30'::date)`, sql`app.receivables_open_as_at('2026-11-30'::date)`, sql`app.customer_balance_changes('2026-11-01'::date, '2026-11-30'::date, 'day')`])
        await expect(withTenant(reader.userId, tenantA, (tx) => tx.execute(sql`select * from ${call}`)), reader.role).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    // A member of North sees North's entries, whichever branch they ask for, and is told so.
    for (const branch of ["", north, main]) {
      const mine = await summary(inNorth, { on: "2026-11-30", branch });
      expect(mine.totals!.net.toFixed()).toBe("0");
      expect((await summary(inNorth, { on: "2026-11-05", branch })).totals!.net.toFixed()).toBe("6000");
      expect(mine.main.table.period).toContain(branch === north ? "the branch North" : "your branches");
      expect(mine.main.table.rows.some((row) => String(row.cells[1]).includes("Al Noor") || row.cells[1] === "Difference")).toBe(false);
    }
    // Another company sees none of it.
    expect((await summary(stranger, { on: "2026-11-30" })).totals!.owing).toBe(0);
    expect(await tableOf(stranger, { view: "due", on: "2026-11-30" })).toContain("Total unpaid invoices | 0 | 0");
  });

  it("refuses the functions a day or a period that makes no sense", async () => {
    for (const call of [sql`app.customer_balances_as_at(null)`, sql`app.receivables_open_as_at(null)`, sql`app.customer_balance_changes('2026-11-30'::date, '2026-11-01'::date, 'day')`, sql`app.customer_balance_changes('2026-11-01'::date, '2026-11-30'::date, 'week')`])
      await expect(withTenant(as.owner.userId, tenantA, (tx) => tx.execute(sql`select * from ${call}`))).rejects.toMatchObject({ cause: { code: "22023" } });
  });

  it("holds to the books on every day of a December in which everything is taken back or used later", async () => {
    // Daud Stores buys 1,000; the receipt for it is cancelled a week later, and entered again with an earlier date:
    // on the days between, the invoice stood as settled twice.
    invoices.daud = await sell(who.daud, "2026-12-01", "10", hamza);
    const wrong = await receive(who.daud, "2026-12-02", "1000", [[invoices.daud, "1000"]]);
    await cancelReceipt(as.accountant, wrong, { date: "2026-12-09", reason: "Entered in the wrong account" });
    await receive(who.daud, "2026-12-03", "1000", [[invoices.daud, "1000"]]);
    // Bilal's advance pays part of a new invoice; the November refund is cancelled, giving 500 back as credit.
    invoices.bilal = await sell(who.bilal, "2026-12-04", "10", sana, northStore);
    const [paidAhead] = await admin<{ id: string }[]>`select id from public.receipts where tenant_id = ${tenantA} and customer_id = ${who.bilal} and status = 'posted'`;
    await applyAdvance(as.accountant, paidAhead.id, { date: "2026-12-05", allocations: [{ kind: "invoice", id: invoices.bilal, amount: "800" }] });
    const [refund] = await admin<{ id: string }[]>`select id from public.customer_refunds where tenant_id = ${tenantA}`;
    await cancelCustomerRefund(as.owner, refund.id, { date: "2026-12-06", reason: "Money was not collected" });
    // City Motors' write-off is undone. Al Noor pays an invoice and then returns some of it: credit, used later on another.
    const [writeOff] = await admin<{ id: string }[]>`select id from public.bad_debt_write_offs where tenant_id = ${tenantA}`;
    await undoWriteOff(as.owner, writeOff.id, { date: "2026-12-07", reason: "Agreed to pay after all" });
    await receive(who.noor, "2026-12-08", "2000", [[invoices.second, "2000"]]);
    const note = await giveBack(invoices.second, "2026-12-10", "5");
    invoices.third = await sell(who.noor, "2026-12-11", "3", hamza);
    await applyCredit(as.accountant, note, { date: "2026-12-12", allocations: [{ kind: "invoice", id: invoices.third, amount: "200" }] });

    // A cheque of Bilal's, 1,000 paid ahead, clears; 100 of it goes to his invoice in North; then the bank takes it back.
    const cheque = await receive(who.bilal, "2026-12-08", "1000", [], "552102");
    await depositCheque(as.accountant, cheque, { accountId: bank, date: "2026-12-09" });
    await clearCheque(as.accountant, cheque, { date: "2026-12-10", bankCharges: "" });
    await applyAdvance(as.accountant, cheque, { date: "2026-12-11", allocations: [{ kind: "invoice", id: invoices.bilal, amount: "100" }] });
    await bounceCheque(as.accountant, cheque, { date: "2026-12-13", reason: "Returned by the bank" });

    // By hand: 6,200 + 1,000 - 1,000 - 1,000 + 1,000 + 1,000 - 500 + 1,000 - 2,000 - 500 + 300 = 5,500; the cheque came and went.
    expect((await books("2026-12-15")).net).toBe("5500");
    // Four days at a time: each day asks for some twenty reads of its own.
    const days = [...stepsOf("2026-11-01", "2026-12-15", "day"), "2026-07-01", "2026-06-30", TODAY];
    for (let at = 0; at < days.length; at += 4) await Promise.all(days.slice(at, at + 4).map(agree));
    // City Motors' old balance is all there was to the opening: 1,500, and 500 while the write-off stood.
    for (const day of stepsOf("2026-11-25", "2026-12-15", "day")) await branchesAgree(day, day >= "2026-11-25" && day < "2026-12-07" ? "500" : "1500");
    const change = (await summary(as.owner, { view: "change", from: "2026-12-01", to: "2026-12-15" })).main.table.rows;
    for (const [at, day] of stepsOf("2026-12-01", "2026-12-15", "day").entries()) expect(last(change[at].cells).toFixed(), day).toBe((await books(day)).net);
    expect(change.slice(18).map((row) => text(row.cells))).toEqual([
      "What returns and corrections were |  |  |  |  | ",
      "Goods returned (credit notes) |  |  |  | -500 | ",
      "Money paid back to customers |  |  |  | -500 | ",
      "Written off as bad debts |  |  |  | 1000 | ",
      "Cheques that bounced |  |  |  | 1000 | ",
      "Receipts cancelled |  |  |  | 1000 | ",
    ]);
    // Daud Stores paid an invoice of Main with a receipt entered for no branch: Main does not show him as owing it.
    expect((await tableOf(as.owner, { on: "2026-12-15", branch: main })).some((row) => row.includes("Daud"))).toBe(false);
    // On the 5th the invoice of Daud Stores stood settled twice: 1,000 in credit, though no advance was taken.
    const between = await tableOf(as.owner, { on: "2026-12-05", city: "Lahore" });
    expect(between.find((row) => row.includes("Daud"))).toBe("C-004 | Daud Stores |  | lahore | hamza@balance.test | 1000 |  | 03-12-2026 | 1000");
    expect(await tableOf(as.owner, { view: "due", on: "2026-12-05" })).toContain("Difference |  | 0");

    // Today, it is the unpaid invoices of Aged receivables, customer by customer.
    const aged = await listCustomerAgeing(as.owner, TODAY);
    const due = (await summary(as.owner, { view: "due", on: TODAY })).main.table.rows;
    const sum = (pick: (row: (typeof aged)[number]) => Decimal) => aged.reduce((total, row) => total.plus(pick(row)), new Decimal(0)).toFixed();
    expect(last(due.find((row) => row.cells[0] === "Total unpaid invoices")!.cells).toFixed()).toBe(sum((row) => row.total));
    expect(last(due[0].cells).toFixed()).toBe(sum((row) => row.overdue));
  });

  it("keeps what was once settled on an opening balance that has been reversed and entered again", async () => {
    // City Motors' write-off of 1,000 stood from 25 November to 7 December. Its opening balance is now
    // reversed and posted again: the new line knows nothing of the write-off, and the books still do.
    // (Reversing leaves the same lines as a draft, to put right and post.)
    await reverseOpening(as.owner);
    await postOpening(as.owner);
    await Promise.all(["2026-07-01", "2026-11-24", "2026-11-30", "2026-12-07"].map(agree));
    const rows = await tableOf(as.owner, { view: "due", on: "2026-11-30" });
    expect(rows).toContain("Set against invoices on that day, and taken back since |  | -1000");
    expect(rows).toContain("Owed, less what is in credit |  | 6200");
  });

  it("offers the cities customers are picked by: the one on their main address", async () => {
    await admin`insert into public.party_addresses ${admin([{ tenant_id: tenantA, customer_id: who.bilal, is_primary: false, line: "Godown", city: "Quetta", created_by: userIds.owner, updated_by: userIds.owner }])}`;
    const { cities } = await summary(as.owner, { on: "2026-11-30" });
    expect(cities.map((city) => city.toLowerCase())).toEqual(["karachi", "lahore"]);
  });

  it("sees the figures and the books at the same moment, however busy the office is", async () => {
    const reads = async () => {
      const notes: string[] = [];
      for (let at = 0; at < 8; at += 1) for (const view of ["owing", "change", "due"]) notes.push(...(await getBalanceSummary(as.owner, readBalanceFilter({ view }, today))).main.table.notes);
      return notes;
    };
    const post = async () => {
      for (let at = 0; at < 12; at += 1) await receive(who.city, today, "1", []);
      return [];
    };
    const [notes] = await Promise.all([reads(), post(), post()]);
    expect(notes.filter((note) => note.includes("do not agree"))).toEqual([]);
  });

  it("counts a counter sale as sold and received, and says which invoices are dated ahead", async () => {
    const asked = readBalanceFilter({ view: "change", from: today, to: today }, today);
    const cells = async () => (await getBalanceSummary(as.owner, asked)).main.table.rows[0].cells.map((cell) => (cell instanceof Decimal ? cell.toNumber() : 0));
    const before = await cells();
    await postCounterSale(as.owner, { date: today, warehouseId: mainStore, buyerName: "Passing Buyer", buyerPhone: "", notes: "", lines: [{ itemId: lamp, quantity: "3", unitId: "", unitPrice: "", discountPercent: "", description: "" }], shares: [], method: "cash", accountId: cash, reference: "" });
    const after = await cells();
    expect([after[2] - before[2], after[3] - before[3], after[5] - before[5]]).toEqual([300, -300, 0]);
    // Dated five days ahead: Aged receivables has it at once, the balance summary from its own date, and says so.
    await sell(who.daud, addDays(today, 5), "4", hamza);
    for (const view of ["owing", "change", "due"]) {
      for (const reader of [as.owner, as.recovery_officer]) {
        const { table } = (await getBalanceSummary(reader, readBalanceFilter({ view }, today))).main;
        expect(table.notes.some((note) => note.startsWith("Not counted yet: 1 invoice dated after today, for 400.00.")), `${view}, ${reader.role}`).toBe(true);
        expect(table.notes.some((note) => note.includes("do not agree"))).toBe(false);
      }
    }
    expect((await getBalanceSummary(inNorth, readBalanceFilter({}, today))).main.table.notes.some((note) => note.startsWith("Not counted yet"))).toBe(false);
  });
});
