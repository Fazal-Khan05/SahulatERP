import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { savePlan } from "@/modules/commissions/commands";
import { applyCredit, postCreditNote, saveCreditNoteDraft, startCreditNote } from "@/modules/credit-notes/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { cancelCustomerRefund, recordCustomerRefund } from "@/modules/customer-refunds/commands";
import { getRefund, getRefundable, listRefunds } from "@/modules/customer-refunds/queries";
import { addUnit, createItem } from "@/modules/items/commands";
import { addAccount, seedAccounts } from "@/modules/ledger/commands";
import { getImportState, getOpeningCheck } from "@/modules/data-import/queries";
import { todayIso } from "@/lib/format";
import { openFiscalYear, setPeriodLocked } from "@/modules/numbering/commands";
import { addOpenDocument, postOpening, reverseOpening, startOpening } from "@/modules/opening/commands";
import { createParty } from "@/modules/parties/commands";
import { applyAdvance, cancelReceipt, clearCheque, depositCheque, postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import { getCustomerRecovery, getCustomerStatement, getReceivablesInBooks, listCustomerAgeing } from "@/modules/recovery/queries";
import { ageingTable, overdueCustomers } from "@/modules/recovery/rules";
import { postInvoice, saveInvoiceDraft, saveSalesDraft, startInvoice, submitSalesDocument } from "@/modules/sales/commands";
import { getSalesDocument } from "@/modules/sales/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { seedStock } from "../../../tests/support/stock";
import { recordWriteOff, undoWriteOff } from "./commands";
import { getWriteOff, listWriteOffs, openForWriteOff } from "./queries";

// Batch D against a real database, through the app's own path (app_runtime, withTenant,
// row-level security): money paid back to a customer and bad debts written off. The journals each
// posts, the numbers, the customer statement and the ageing, cancelling and undoing by reversal,
// commission (a write-off never releases any), the sales tax on a registered company's invoice,
// and what the database refuses: roles, a locked period, another company, a refund above the
// credit, a write-off above what is owed, credit paid back and then set against an invoice.
// Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-money-back-test";
const tenantA = randomUUID(); // not registered for sales tax
const tenantT = randomUUID(); // registered: 18% on every line
const roles = ["owner", "accountant", "auditor", "recovery_officer", "salesperson"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const hamza = randomUUID();
const branchClerk = randomUUID();
const ownerT = randomUUID();
const branch = randomUUID();
const warehouse = randomUUID();
const warehouseT = randomUUID();
const ctx = (userId: string, tenantId: string, role: TenantContext["role"], branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@money-back.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<(typeof roles)[number], TenantContext>;
const branchAccountant = ctx(branchClerk, tenantA, "accountant", [branch]);
const taxed = ctx(ownerT, tenantT, "owner");

let admin: AdminSql;
let lamp: string;
let lampT: string;
let retailer: string;
let other: string; // a second customer of company A
let third: string; // a third, who owes an opening balance as well
let retailerT: string;
let cash: string;
let bank: string;
let cashT: string;
let chequeNo = 771000;

async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
/** A posted invoice straight from an order, for hamza (2% commission from September), of so many lamps at 100. */
async function sell(date: string, quantity: string, customer = retailer, who: TenantContext = as.owner): Promise<string> {
  const plain = who.tenantId === tenantA;
  const line = { itemId: plain ? lamp : lampT, quantity, unitId: "", unitPrice: "", discountPercent: "", description: "" };
  const order = await saveSalesDraft(who, null, { kind: "order", date, customerId: customer, warehouseId: plain ? warehouse : warehouseT, lines: [line], shares: plain ? [{ userId: hamza, percent: "100" }] : [] });
  await submitSalesDocument(who, order.id, undefined, { reason: "Test order" }).catch(async () => submitSalesDocument(who, order.id));
  const { id } = await startInvoice(who, order.id);
  const draft = (await getSalesDocument(who, id))!;
  await saveInvoiceDraft(who, id, { date, lines: draft.lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
  await postInvoice(who, id);
  return id;
}
/** Cash received, set against the invoices named; anything beyond them is the customer's advance. */
async function cashIn(date: string, amount: string, pays: [string, string][] = [], customer = retailer): Promise<string> {
  const draft = await saveReceiptDraft(as.accountant, null, { date, customerId: customer, method: "cash", accountId: cash, amount, allocations: pays.map(([id, paid]) => ({ kind: "invoice", id, amount: paid })) });
  await postReceipt(as.accountant, draft.id);
  return draft.id;
}
async function chequeIn(date: string, amount: string): Promise<string> {
  chequeNo += 1;
  const draft = await saveReceiptDraft(as.accountant, null, { date, customerId: retailer, method: "cheque", amount, chequeNumber: String(chequeNo), chequeBank: "Meezan Bank", chequeDate: date, allocations: [] });
  await postReceipt(as.accountant, draft.id);
  return draft.id;
}
const refund = (change: Record<string, unknown> = {}) => ({ customerId: retailer, date: "2026-11-10", accountId: cash, amount: "1000", reference: "", memo: "", ...change });
const journal = async (number: string) =>
  (
    await admin<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id in (${tenantA}, ${tenantT}) and j.document_number = ${number} and j.source_type <> 'reversal' order by j.created_at, l.line_no`
  ).map((r) => r.line);
const n = (value: Decimal | string) => new Decimal(value).toFixed(4).replace(/\.?0+$/, "");
async function standing(invoiceId: string): Promise<string[]> {
  const rows = await admin<{ earned: string; released: string }[]>`select earned::text, released::text from public.commission_accruals where invoice_id = ${invoiceId} order by kind, level`;
  return rows.map((r) => `${n(r.earned)} / ${n(r.released)}`);
}
const movements = async (invoiceId: string) =>
  (await admin<{ type: string; amount: string }[]>`select m.type, m.amount::text from public.commission_movements m join public.commission_accruals a on a.id = m.accrual_id where a.invoice_id = ${invoiceId} order by m.seq`).map((r) => `${r.type} ${n(r.amount)}`);
const owedOn = async (who: TenantContext, customer: string) => (await openForWriteOff(who, customer)).map((i) => `${i.number} ${n(i.outstanding)}`);
const balance = async (tenantId: string, control: string) =>
  n((await admin<{ v: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as v from public.journal_lines l join public.accounts a on a.id = l.account_id where l.tenant_id = ${tenantId} and a.control_type = ${control}`)[0].v);

describe.skipIf(!hasDb)("money paid back to customers, and bad debts written off", { timeout: 600_000 }, () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantT}, ${PREFIX + " T"}, ${ownerT})`;
    const branchT = randomUUID();
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${branch}, ${tenantA}, 'Main', ${userIds.owner}), (${branchT}, ${tenantT}, 'Main', ${ownerT})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${warehouse}, ${tenantA}, ${branch}, 'Main store', ${userIds.owner}), (${warehouseT}, ${tenantT}, ${branchT}, 'Main store', ${ownerT})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: hamza, email: "hamza@money-back.test", role: "salesperson", branch_ids: null, created_by: userIds.owner },
      { tenant_id: tenantA, user_id: branchClerk, email: branchAccountant.email, role: "accountant", branch_ids: [branch], created_by: userIds.owner },
      { tenant_id: tenantT, user_id: ownerT, email: taxed.email, role: "owner", branch_ids: null, created_by: ownerT },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenantA}, false, 'trading', ${userIds.owner})`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, strn, tax_rates_confirmed_at, accounts_template, completed_by) values (${tenantT}, true, '1234567890123', now(), 'trading', ${ownerT})`;
    await admin`select app.seed_tax_defaults(${tenantT}, ${ownerT})`;
    for (const owner of [as.owner, taxed]) {
      await setBaseCurrency(owner, { code: "PKR", name: "Pakistani Rupee" });
      await seedAccounts(owner, "trading");
      await openFiscalYear(owner, { month: "7", year: "2026" });
    }
    const account = async (tenantId: string, code: string) => (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantId} and code = ${code}`)[0].id;
    cash = await account(tenantA, "1111");
    cashT = await account(tenantT, "1111");
    bank = (await addAccount(as.owner, { parentId: await account(tenantA, "1120"), name: "HBL current account", code: "", kind: "account" })).id;
    lamp = (await createItem(as.owner, { code: "LT-1", name: "Lamp", unit: (await addUnit(as.owner, { code: "pc", name: "Piece" })).id, defaultPrice: "100" })).id;
    lampT = (await createItem(taxed, { code: "LT-1", name: "Lamp", unit: (await addUnit(taxed, { code: "pc", name: "Piece" })).id, defaultPrice: "100" })).id;
    retailer = (await createParty(as.owner, "customer", { name: "Corner Shop", code: "C-001" })).id;
    other = (await createParty(as.owner, "customer", { name: "Second Shop", code: "C-002" })).id;
    third = (await createParty(as.owner, "customer", { name: "Third Shop", code: "C-003" })).id;
    // The books open on 1 July: the third shop still owes 1,500 on an old invoice.
    await startOpening(as.owner, { date: "2026-07-01" });
    await addOpenDocument(as.owner, "receivable", { party: "C-003", documentNumber: "OLD-9", documentDate: "2026-06-10", dueDate: "2026-06-25", amount: "1500" });
    await postOpening(as.owner);
    retailerT = (await createParty(taxed, "customer", { name: "Registered Dealer", code: "C-001", registrationType: "registered", ntn: "1234567", strn: "3277876123456", atlStatus: "active" })).id;
    await seedStock(admin, { tenantId: tenantA, warehouseId: warehouse, userId: userIds.owner, itemId: lamp, quantity: "100000", value: "5000000" });
    await seedStock(admin, { tenantId: tenantT, warehouseId: warehouseT, userId: ownerT, itemId: lampT, quantity: "100000", value: "5000000" });
    await savePlan(as.owner, null, { name: "Standard plan", kind: "flat", rate: "2", from: "2026-09-01", to: "" });
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantT]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("gives every company a Bad debts account, new ones in the starting chart", async () => {
    const rows = await admin<{ code: string; name: string; type: string; parent: string }[]>`
      select a.code, a.name, a.type, p.code as parent from public.accounts a join public.accounts p on p.id = a.parent_id
      where a.tenant_id in (${tenantA}, ${tenantT}) and a.control_type = 'bad_debts' and a.is_control order by a.tenant_id`;
    expect(rows).toEqual([
      { code: "5340", name: "Bad debts", type: "expense", parent: "5200" },
      { code: "5340", name: "Bad debts", type: "expense", parent: "5200" },
    ]);
  });

  it("pays an advance back out of cash, refuses more than the credit, and never lets the same advance pay an invoice too", async () => {
    const invoice = await sell("2026-11-02", "100"); // 10,000
    const receipt = await cashIn("2026-11-03", "15000", [[invoice, "10000"]]); // 5,000 left as an advance
    expect((await getRefundable(as.accountant, retailer)).map((s) => `${s.kind} ${n(s.left)}`)).toEqual(["receipt 5000"]);
    await expect(recordCustomerRefund(as.owner, refund({ amount: "6000" }))).rejects.toThrow("more than the customer's credit");
    // Before the money came in, there was nothing to pay back.
    await expect(recordCustomerRefund(as.owner, refund({ date: "2026-11-02" }))).rejects.toThrow("more than the customer's credit");

    const key = randomUUID();
    const first = await recordCustomerRefund(as.accountant, { ...refund({ amount: "3,000", reference: "Slip 9", memo: "Advance not needed" }), clientKey: key });
    expect(first.number).toBe("CR-2627-00001");
    // Sent again from the same form: recorded once.
    expect(await recordCustomerRefund(as.accountant, { ...refund({ amount: "3000" }), clientKey: key })).toEqual(first);
    await expect(recordCustomerRefund(as.accountant, { ...refund({ amount: "9" }), clientKey: key })).rejects.toThrow("already sent with other figures");
    expect(await journal("CR-2627-00001")).toEqual(["2130 3000 / 0", "1111 0 / 3000"]);
    expect((await getRefundable(as.owner, retailer)).map((s) => n(s.left))).toEqual(["2000"]);
    const shown = (await getRefund(as.auditor, first.id))!;
    expect([shown.status, shown.reference, shown.memo, shown.used.map((u) => `${u.what} ${n(u.amount)}`)]).toEqual(["posted", "Slip 9", "Advance not needed", [`Advance on receipt ${(await admin`select number from public.receipts where id = ${receipt}`)[0].number} 3000`]]);
    expect((await listRefunds(as.auditor)).map((r) => r.number)).toContain("CR-2627-00001");

    // What was paid back cannot also be set against an invoice; what is left can.
    const second = await sell("2026-11-04", "30"); // 3,000
    await expect(applyAdvance(as.accountant, receipt, { date: "2026-11-05", allocations: [{ kind: "invoice", id: second, amount: "2500" }] })).rejects.toThrow("paid back to the customer");
    await applyAdvance(as.accountant, receipt, { date: "2026-11-05", allocations: [{ kind: "invoice", id: second, amount: "2000" }] });
    expect(await getRefundable(as.owner, retailer)).toEqual([]);
    // The receipt is not cancelled while the refund stands.
    await expect(cancelReceipt(as.accountant, receipt, { date: "2026-11-06", reason: "Entered twice" })).rejects.toThrow("Cancel that refund first");

    // Cancelling the refund gives the customer the credit back, with a reversal under the same number.
    await expect(cancelCustomerRefund(as.owner, first.id, { date: "2026-11-01", reason: "Too early" })).rejects.toThrow("before the refund's own date");
    await cancelCustomerRefund(as.owner, first.id, { date: "2026-11-12", reason: "Customer kept it as an advance" });
    await expect(cancelCustomerRefund(as.owner, first.id, { date: "2026-11-12", reason: "Again" })).rejects.toThrow("already been cancelled");
    expect((await getRefund(as.owner, first.id))!.reversal.map((l) => `${l.account.slice(0, 4)} ${n(l.debit)} / ${n(l.credit)}`)).toEqual(["2130 0 / 3000", "1111 3000 / 0"]);
    expect((await getRefundable(as.owner, retailer)).map((s) => n(s.left))).toEqual(["3000"]);

    // The statement shows both, and the audit trail has who did what.
    const statement = (await getCustomerStatement(as.recovery_officer, retailer, { from: "2026-11-01", to: "2026-11-30" }))!.statement;
    expect(statement.rows.filter((r) => r.number?.startsWith("CR-2627-00001")).map((r) => `${r.number}: ${r.what} ${n(r.debit)} / ${n(r.credit)}`)).toEqual([
      "CR-2627-00001: Money paid back 3000 / 0",
      "CR-2627-00001 cancelled: Refund cancelled 0 / 3000",
    ]);
    const audit = await admin<{ action: string; actor_role: string }[]>`select action, actor_role from public.audit_log where tenant_id = ${tenantA} and entity_id = ${first.id} order by at, id`;
    expect(audit).toEqual([
      { action: "customer_refund.record", actor_role: "accountant" },
      { action: "customer_refund.cancel", actor_role: "owner" },
    ]);
  });

  it("pays back a credit note's credit after the invoice was paid, and a cheque only once it has cleared", async () => {
    const invoice = await sell("2026-11-08", "20", other); // 2,000
    await cashIn("2026-11-08", "2000", [[invoice, "2000"]], other);
    const { id: note } = await startCreditNote(as.accountant, invoice);
    const [line] = await admin<{ id: string }[]>`select id from public.sales_lines where document_id = ${invoice}`;
    await saveCreditNoteDraft(as.accountant, note, { date: "2026-11-09", lines: [{ sourceLineId: line.id, quantity: "5", damaged: "" }] });
    const posted = await postCreditNote(as.accountant, note);
    expect(n(posted.leftAsCredit.toFixed(4))).toBe("500");
    expect((await getRefundable(as.owner, other)).map((s) => `${s.kind} ${s.number} ${n(s.left)}`)).toEqual([`credit_note ${posted.number} 500`]);
    await recordCustomerRefund(as.owner, refund({ customerId: other, accountId: bank, amount: "300", date: "2026-11-09" }));
    const later = await sell("2026-11-10", "10", other);
    await expect(applyCredit(as.owner, note, { date: "2026-11-10", allocations: [{ kind: "invoice", id: later, amount: "300" }] })).rejects.toThrow("paid back to the customer");
    await applyCredit(as.owner, note, { date: "2026-11-10", allocations: [{ kind: "invoice", id: later, amount: "200" }] });
    expect(await getRefundable(as.owner, other)).toEqual([]);

    // A cheque's advance is not money in hand until it clears.
    const cheque = await chequeIn("2026-11-11", "700");
    expect((await getRefundable(as.owner, retailer)).some((s) => s.id === cheque)).toBe(false);
    await depositCheque(as.accountant, cheque, { accountId: bank, date: "2026-11-12" });
    await clearCheque(as.accountant, cheque, { date: "2026-11-13", bankCharges: "" });
    expect((await getRefundable(as.owner, retailer)).find((s) => s.id === cheque)).toMatchObject({ kind: "receipt", date: "2026-11-13" });
  });

  it("refuses a refund to the wrong roles, in a locked period, from another company, or not in rupees and paisa", async () => {
    const call = (customer: string, account: string, amount = "10", date = "2026-11-14") =>
      sql`select app.record_customer_refund(${randomUUID()}::uuid, ${customer}::uuid, ${date}::date, ${account}::uuid, ${amount}::numeric, null, null)`;
    for (const who of [as.auditor, as.recovery_officer, as.salesperson, branchAccountant]) expect(await codeOf(who, call(retailer, cash))).toBe("42501");
    await expect(recordCustomerRefund(as.recovery_officer, refund())).rejects.toThrow("Only the owner or an accountant");
    await expect(recordCustomerRefund(branchAccountant, refund())).rejects.toThrow("works in every branch");
    expect(await codeOf(as.owner, call(retailer, cash, "10.005"))).toBe("SE154");
    expect(await codeOf(as.owner, call(retailer, cash, "10", "2027-01-01"))).toBe("SE333");
    expect(await codeOf(as.owner, call(retailerT, cash))).toBe("SE150");
    expect(await codeOf(as.owner, call(retailer, cashT))).toBe("SE331");
    expect(await codeOf(taxed, call(retailer, cashT))).toBe("SE150");
    // Nobody writes the tables, or their audit rows, but the functions.
    expect(await codeOf(as.owner, sql`update public.customer_refunds set amount = 1`)).toBe("42501");
    expect(await codeOf(as.owner, sql`insert into public.customer_refund_sources (tenant_id, refund_id, receipt_id, amount) values (${tenantA}, ${randomUUID()}, ${randomUUID()}, 1)`)).toBe("42501");
    expect(await codeOf(as.owner, sql`insert into public.audit_log (tenant_id, actor_user_id, actor_role, action, entity) values (${tenantA}, ${userIds.owner}, 'owner', 'customer_refund.record', 'customer_refund')`)).not.toBeUndefined();
    // A salesperson, and a member limited to a branch, read none of it.
    expect(await withTenant(as.salesperson.userId, tenantA, (tx) => tx.execute(sql`select id from public.customer_refunds`))).toHaveLength(0);
    expect(await withTenant(branchClerk, tenantA, (tx) => tx.execute(sql`select id from public.customer_refunds`))).toHaveLength(0);
  });

  it("writes off what is left of an invoice, releases no commission, and takes the invoice off the overdue list and the ageing", async () => {
    const invoice = await sell("2026-10-01", "100"); // 10,000, hamza earns 200
    const number = (await admin`select number from public.sales_documents where id = ${invoice}`)[0].number as string;
    await cashIn("2026-10-15", "4000", [[invoice, "4000"]]);
    expect(await standing(invoice)).toEqual(["200 / 80"]);
    expect(await owedOn(as.owner, retailer)).toContain(`${number} 6000`);

    await expect(recordWriteOff(as.owner, { customerId: retailer, date: "2026-11-15", reason: "Shop closed", amounts: { [invoice]: "6000.01" } })).rejects.toThrow("at most 6000.00");
    expect(await codeOf(as.owner, sql`select app.record_bad_debt_write_off(${randomUUID()}::uuid, ${retailer}::uuid, '2026-11-15'::date, 'Shop closed', ${JSON.stringify([{ invoice_id: invoice, amount: "6000.01" }])}::jsonb)`)).toBe("SE155");
    await expect(recordWriteOff(as.owner, { customerId: retailer, date: "2026-11-15", reason: "x", amounts: { [invoice]: "6000" } })).rejects.toThrow("Say why");
    const written = await recordWriteOff(as.accountant, { customerId: retailer, date: "2026-11-15", reason: "Shop closed, owner not traced", amounts: { [invoice]: "6,000" } });
    expect(written.number).toBe("BD-2627-00001");
    expect(await journal("BD-2627-00001")).toEqual(["5340 6000 / 0", "1200 0 / 6000"]);
    // In the invoice's branch.
    const [line] = await admin<{ branch_id: string }[]>`select j.branch_id from public.journals j where j.tenant_id = ${tenantA} and j.document_number = 'BD-2627-00001'`;
    expect(line.branch_id).toBe(branch);

    // Nothing is released by it: commission waits for money that never comes.
    expect(await standing(invoice)).toEqual(["200 / 80"]);
    expect(await movements(invoice)).toEqual(["accrued 200", "released 80"]);
    // Gone from what is owed, and so from the overdue list and the ageing, which still agree with the books.
    expect(await owedOn(as.owner, retailer)).not.toContain(`${number} 6000`);
    const ageing = await listCustomerAgeing(as.owner, "2026-12-01");
    const total = ageing.reduce((sum, row) => sum.plus(row.total), new Decimal(0));
    expect(n(total)).toBe(n((await getReceivablesInBooks(as.owner))!));
    // Nothing more can be paid of it, nor written off.
    await expect(cashIn("2026-11-16", "100", [[invoice, "100"]])).rejects.toThrow();
    expect(await codeOf(as.owner, sql`select app.record_bad_debt_write_off(${randomUUID()}::uuid, ${retailer}::uuid, '2026-11-16'::date, 'Again', ${JSON.stringify([{ invoice_id: invoice, amount: "1" }])}::jsonb)`)).toBe("SE155");

    // Sent again with the same key: the same lines return the number; other lines are refused.
    const again = (lines: unknown) => sql`select app.record_bad_debt_write_off(${written.id}::uuid, ${retailer}::uuid, '2026-11-15'::date, 'Shop closed', ${JSON.stringify(lines)}::jsonb)`;
    expect(await withTenant(as.owner.userId, tenantA, (tx) => tx.execute<{ record_bad_debt_write_off: string }>(again([{ invoice_id: invoice, amount: "6000.00" }])))).toEqual([{ record_bad_debt_write_off: "BD-2627-00001" }]);
    expect(await codeOf(as.owner, again([{ invoice_id: randomUUID(), amount: "6000" }]))).toBe("SE158");
    const shown = (await getWriteOff(as.auditor, written.id))!;
    expect([shown.status, shown.lines.map((l) => `${l.number} ${n(l.amount)} ${n(l.taxPart)}`)]).toEqual(["posted", [`${number} 6000 0`]]);
    expect((await listWriteOffs(as.auditor)).map((w) => w.number)).toContain("BD-2627-00001");

    // Undone: the invoice is owed again, and money that comes in is a normal receipt that releases the rest.
    await expect(undoWriteOff(as.owner, written.id, { date: "2026-11-14", reason: "Wrong day" })).rejects.toThrow("before the write-off's own date");
    await undoWriteOff(as.owner, written.id, { date: "2026-11-20", reason: "Owner found, will pay" });
    await expect(undoWriteOff(as.owner, written.id, { date: "2026-11-20", reason: "Again" })).rejects.toThrow("already been undone");
    expect(await owedOn(as.owner, retailer)).toContain(`${number} 6000`);
    await cashIn("2026-11-21", "6000", [[invoice, "6000"]]);
    expect(await standing(invoice)).toEqual(["200 / 200"]);
    const statement = (await getCustomerStatement(as.owner, retailer, { from: "2026-11-15", to: "2026-11-20" }))!.statement;
    expect(statement.rows.filter((r) => r.number?.startsWith("BD-2627-00001")).map((r) => `${r.number}: ${r.what} ${n(r.debit)} / ${n(r.credit)}`)).toEqual([
      "BD-2627-00001: Written off as bad debt 0 / 6000",
      "BD-2627-00001 undone: Write-off undone 6000 / 0",
    ]);
    const audit = await admin<{ action: string }[]>`select action from public.audit_log where tenant_id = ${tenantA} and entity_id = ${written.id} order by at, id`;
    expect(audit.map((a) => a.action)).toEqual(["bad_debt.write_off", "bad_debt.undo"]);
  });

  it("writes off part of an invoice and leaves the rest owed; commission is released only on what is later paid", async () => {
    const invoice = await sell("2026-11-01", "50"); // 5,000, hamza earns 100
    const number = (await admin`select number from public.sales_documents where id = ${invoice}`)[0].number as string;
    await recordWriteOff(as.owner, { customerId: retailer, date: "2026-11-16", reason: "Agreed discount on a bad account", amounts: { [invoice]: "2000" } });
    expect(await owedOn(as.owner, retailer)).toContain(`${number} 3000`);
    await cashIn("2026-11-17", "3000", [[invoice, "3000"]]);
    // 3,000 of 5,000 came in: 60% of the commission, never the written-off 40%.
    expect(await standing(invoice)).toEqual(["100 / 60"]);
    expect((await owedOn(as.owner, retailer)).some((row) => row.startsWith(`${number} `))).toBe(false);
  });

  it("keeps the sales tax of a registered company's invoice as declared, and notes its share", async () => {
    const invoice = await sell("2026-11-03", "1", retailerT, taxed); // 100 + 18% = 118
    const [doc] = await admin<{ total: string; tax: string }[]>`select total::text, (tax_total + further_tax_total + extra_tax_total)::text as tax from public.sales_documents where id = ${invoice}`;
    const outputBefore = await balance(tenantT, "output_tax");
    const written = await recordWriteOff(taxed, { customerId: retailerT, date: "2026-11-18", reason: "Dealer gone out of business", amounts: { [invoice]: new Decimal(doc.total).toFixed(2) } });
    const shown = (await getWriteOff(taxed, written.id))!;
    expect(n(shown.lines[0].taxPart)).toBe(n(doc.tax));
    expect(n(shown.amount)).toBe(n(doc.total));
    expect(await balance(tenantT, "output_tax")).toBe(outputBefore);
    expect(await balance(tenantT, "bad_debts")).toBe(n(doc.total));
  });

  it("refuses a write-off to the wrong roles, in a locked period, or of another company's invoice", async () => {
    const invoice = await sell("2026-08-05", "10"); // before the plan: no commission
    const theirs = await sell("2026-11-04", "1", retailerT, taxed);
    const call = (customer: string, id: string, date = "2026-11-19", who = "1") =>
      sql`select app.record_bad_debt_write_off(${randomUUID()}::uuid, ${customer}::uuid, ${date}::date, 'Gone', ${JSON.stringify([{ invoice_id: id, amount: who }])}::jsonb)`;
    for (const who of [as.auditor, as.recovery_officer, as.salesperson, branchAccountant]) expect(await codeOf(who, call(retailer, invoice))).toBe("42501");
    await expect(recordWriteOff(as.recovery_officer, { customerId: retailer, date: "2026-11-19", reason: "Gone", amounts: { [invoice]: "1" } })).rejects.toThrow("Only the owner or an accountant");
    expect(await codeOf(as.owner, call(retailer, theirs))).toBe("SE155");
    expect(await codeOf(as.owner, call(retailerT, theirs))).toBe("SE150");
    expect(await codeOf(as.owner, call(retailer, invoice, "2026-08-04"))).toBe("SE155");
    expect(await codeOf(as.owner, sql`select app.record_bad_debt_write_off(${randomUUID()}::uuid, ${retailer}::uuid, '2026-11-19'::date, 'Gone', ${JSON.stringify([{ invoice_id: invoice, amount: "1.005" }])}::jsonb)`)).toBe("SE154");
    expect(await codeOf(as.owner, sql`update public.bad_debt_write_offs set amount = 1`)).toBe("42501");
    expect(await codeOf(as.owner, sql`insert into public.audit_log (tenant_id, actor_user_id, actor_role, action, entity) values (${tenantA}, ${userIds.owner}, 'owner', 'bad_debt.write_off', 'bad_debt_write_off')`)).not.toBeUndefined();

    // A locked period: neither a write-off nor a refund is dated in it.
    await cashIn("2026-08-06", "500");
    const [august] = await admin<{ id: string }[]>`select id from public.fiscal_periods where tenant_id = ${tenantA} and '2026-08-20'::date between starts_on and ends_on`;
    await setPeriodLocked(as.owner, august.id, true);
    try {
      expect(await codeOf(as.owner, call(retailer, invoice, "2026-08-20"))).toBe("SE002");
      await expect(recordWriteOff(as.owner, { customerId: retailer, date: "2026-08-20", reason: "Gone", amounts: { [invoice]: "1" } })).rejects.toThrow(/locked/);
      await expect(recordCustomerRefund(as.owner, refund({ date: "2026-08-20", amount: "100" }))).rejects.toThrow(/locked/);
    } finally {
      await setPeriodLocked(as.owner, august.id, false);
    }
  });
  it("keeps every reader of open invoices in agreement after a write-off and after it is undone", async () => {
    const invoice = await sell("2026-10-05", "40", third); // 4,000, due the same day
    const number = (await admin`select number from public.sales_documents where id = ${invoice}`)[0].number as string;
    const [opening] = await admin<{ id: string }[]>`select id from public.opening_balances where tenant_id = ${tenantA} and document_number = 'OLD-9'`;
    const today = todayIso(new Date());
    /** What each reader says the third shop owes, and whether the books agree. */
    const readers = async () => {
      const ageing = await listCustomerAgeing(as.owner, today);
      const mine = ageing.find((row) => row.customerId === third);
      const books = (await getReceivablesInBooks(as.owner))!;
      const table = ageingTable(ageing, today, books);
      const check = (await getOpeningCheck(as.owner, today, await getImportState(as.owner))).agreements.find((a) => a.what === "receivables")!;
      const recovery = (await getCustomerRecovery(as.recovery_officer, third, today))!;
      const statement = (await getCustomerStatement(as.recovery_officer, third, { from: "2026-07-01", to: today }))!.statement;
      return {
        overdue: n(overdueCustomers(ageing).find((row) => row.customerId === third)?.overdue ?? "0"),
        aged: n(mine?.total ?? "0"),
        inAgeingReport: JSON.stringify(table).includes("Third Shop"),
        recovery: n(recovery.ageing.total),
        recoveryItems: recovery.items.map((i) => `${i.number} ${n(i.outstanding)}`),
        statement: n(statement.closing),
        openForReceipts: await owedOn(as.accountant, third),
        openingCheckDifference: n(check.difference),
        ageingAgainstBooks: n(ageing.reduce((sum, row) => sum.plus(row.total), new Decimal(0)).minus(books)),
      };
    };
    const owing = {
      overdue: "5500",
      aged: "5500",
      inAgeingReport: true,
      recovery: "5500",
      recoveryItems: ["OLD-9 1500", `${number} 4000`],
      statement: "5500",
      openForReceipts: ["OLD-9 1500", `${number} 4000`],
      openingCheckDifference: "0",
      ageingAgainstBooks: "0",
    };
    expect(await readers()).toEqual(owing);

    // The invoice and the opening balance written off in one: one journal, the whole company's (an opening balance has no branch).
    const written = await recordWriteOff(as.owner, { customerId: third, date: "2026-11-22", reason: "Closed down", amounts: { [invoice]: "4000", [opening.id]: "1500" } });
    expect(await journal((await getWriteOff(as.owner, written.id))!.number)).toEqual(["5340 5500 / 0", "1200 0 / 1500", "1200 0 / 4000"].sort((a, b) => (a.startsWith("5340") ? -1 : b.startsWith("5340") ? 1 : 0)));
    expect((await admin`select branch_id from public.journals where tenant_id = ${tenantA} and source_type = 'bad_debt' and source_id = ${written.id}`)[0].branch_id).toBeNull();
    // Someone who may not see sales is told it was an invoice, never that it was an opening balance.
    const writtenLines = async () => (await getWriteOff(as.accountant, written.id))!.lines.map((l) => `${l.number} ${n(l.amount)}`);
    const seen = await writtenLines();
    await admin`update public.memberships set area_limits = ${admin.json({ sales: "none" })} where tenant_id = ${tenantA} and user_id = ${as.accountant.userId}`;
    expect(await writtenLines()).toEqual(seen.map((line) => (line.endsWith(" 4000") ? "An invoice 4000" : line)));
    await admin`update public.memberships set area_limits = null where tenant_id = ${tenantA} and user_id = ${as.accountant.userId}`;
    expect(await readers()).toEqual({ ...owing, overdue: "0", aged: "0", inAgeingReport: false, recovery: "0", recoveryItems: [], statement: "0", openForReceipts: [] });
    // A receipt can no longer be set against the written-off part, nor an advance.
    await expect(cashIn("2026-11-23", "1", [[invoice, "1"]], third)).rejects.toThrow();
    const advance = await cashIn("2026-11-23", "100", [], third);
    await expect(applyAdvance(as.accountant, advance, { date: "2026-11-23", allocations: [{ kind: "invoice", id: invoice, amount: "1" }] })).rejects.toThrow();
    // Nor are the opening balances reversed, nor goods taken back on the invoice, while it stands.
    const refused = await reverseOpening(as.owner).then(
      () => "reversed",
      (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code,
    );
    expect(refused).toBe("SE159");
    const { id: note } = await startCreditNote(as.accountant, invoice);
    const [line] = await admin<{ id: string }[]>`select id from public.sales_lines where document_id = ${invoice}`;
    await saveCreditNoteDraft(as.accountant, note, { date: "2026-11-23", lines: [{ sourceLineId: line.id, quantity: "4", damaged: "" }] });
    await expect(postCreditNote(as.accountant, note)).rejects.toThrow();
    expect((await admin`select status from public.sales_documents where id = ${note}`)[0].status).toBe("draft");

    // Undone: every reader is back where it was (the 100 advance aside, which is credit, not owed).
    await undoWriteOff(as.accountant, written.id, { date: "2026-11-24", reason: "Wrote off the wrong shop" });
    expect(await readers()).toEqual({ ...owing, statement: "5400" });
    await applyAdvance(as.accountant, advance, { date: "2026-11-24", allocations: [{ kind: "invoice", id: invoice, amount: "100" }] });
    expect(await owedOn(as.accountant, third)).toEqual(["OLD-9 1500", `${number} 3900`]);
  });

  it("pays back a credit note's credit only once its invoice is paid with money in hand", async () => {
    const invoice = await sell("2026-11-24", "10", other); // 1,000
    chequeNo += 1;
    const draft = await saveReceiptDraft(as.accountant, null, { date: "2026-11-24", customerId: other, method: "cheque", amount: "1000", chequeNumber: String(chequeNo), chequeBank: "Meezan Bank", chequeDate: "2026-11-24", allocations: [{ kind: "invoice", id: invoice, amount: "1000" }] });
    await postReceipt(as.accountant, draft.id);
    const { id: note } = await startCreditNote(as.accountant, invoice);
    const [line] = await admin<{ id: string }[]>`select id from public.sales_lines where document_id = ${invoice}`;
    await saveCreditNoteDraft(as.accountant, note, { date: "2026-11-25", lines: [{ sourceLineId: line.id, quantity: "3", damaged: "" }] });
    const posted = await postCreditNote(as.accountant, note);
    expect(n(posted.leftAsCredit.toFixed(4))).toBe("300");
    // The cheque is still in hand: the credit is not cash the company holds.
    expect((await getRefundable(as.owner, other)).some((s) => s.id === note)).toBe(false);
    await depositCheque(as.accountant, draft.id, { accountId: bank, date: "2026-11-26" });
    await clearCheque(as.accountant, draft.id, { date: "2026-11-27", bankCharges: "" });
    expect((await getRefundable(as.owner, other)).find((s) => s.id === note)).toMatchObject({ kind: "credit_note" });
  });
});
