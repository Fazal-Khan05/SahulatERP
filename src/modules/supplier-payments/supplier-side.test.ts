import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { selectUnmatchedBooks } from "@/modules/bank-reconciliation/queries";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { addAccount, seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear, setPeriodLocked } from "@/modules/numbering/commands";
import { listFiscalPeriods } from "@/modules/numbering/queries";
import { addOpenDocument, postOpening, reverseOpening, startOpening } from "@/modules/opening/commands";
import { createParty } from "@/modules/parties/commands";
import { getPurchaseReport } from "@/modules/purchase-reports/queries";
import type { ReportTable } from "@/modules/reports/rules";
import { postReceipt, saveOrderDraft, saveReceiptDraft, submitOrder } from "@/modules/purchasing/commands";
import { getOrder } from "@/modules/purchasing/queries";
import { postBill, saveBillDraft } from "@/modules/supplier-bills/commands";
import { cancelRefund, recordRefund } from "@/modules/supplier-refunds/commands";
import { getRefund, listRefundSources } from "@/modules/supplier-refunds/queries";
import { postReturn, saveReturnDraft } from "@/modules/supplier-returns/commands";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { applyAdvance, applyAdvanceToOpening, cancelPayment, clearCheque, postPayment, savePaymentDraft, stopCheque } from "./commands";
import { getPayment, listCheques, listOpeningOwed } from "./queries";
import { readChequeFilter, type RawPayment } from "./rules";

// Batch C, the supplier side, against a real database through the app's own path: cheques
// issued to suppliers (issued, cleared, stopped), paying bills brought in with the opening
// balances, and money back from a supplier. What each posts, what is refused (roles, a locked
// month, another company, stopping a cheque the bank paid, taking back more than is left), and
// that the books agree with what is owed. Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-supplier-side-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "warehouse_manager"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const scopedId = randomUUID();
const ownerB = randomUUID();
const mainBranch = randomUUID();
const mainWarehouse = randomUUID();
const ctx = (userId: string, tenantId: string, role: TenantContext["role"], branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@side.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<(typeof roles)[number], TenantContext>;
const scoped = ctx(scopedId, tenantA, "accountant", [mainBranch]);
const otherOwner = ctx(ownerB, tenantB, "owner");
const OPENING = "2026-07-01";
const PAID = "2026-11-10";
const CHEQUE_DATE = "2026-11-25";

let admin: AdminSql;
let supplier = "";
let other = "";
let helmet = "";
let bank = "";
let cash = "";
let invoiceNo = 0;

async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const journalOf = async (journalId: string | null) =>
  (
    await admin<{ line: string }[]>`
      select a.code || ': ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text as line
      from public.journal_lines l join public.accounts a on a.id = l.account_id
      where l.journal_id = ${journalId} order by l.line_no`
  ).map((row) => row.line);
/** A locked account's balance as a liability (credit less debit). */
const held = async (control: string) =>
  (
    await admin<{ v: string }[]>`
      select coalesce(sum(l.credit - l.debit), 0)::numeric(20,2)::text as v from public.journal_lines l join public.accounts a on a.id = l.account_id
      where l.tenant_id = ${tenantA} and a.control_type = ${control}`
  )[0].v;
const inBank = async () => (await admin<{ v: string }[]>`select coalesce(sum(debit - credit), 0)::numeric(20,2)::text as v from public.journal_lines where tenant_id = ${tenantA} and account_id = ${bank}`)[0].v;
const show = (table: ReportTable) => table.rows.map((row) => row.cells.map((cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed(2))).join(" | "));

/** Goods ordered, received and billed in full: the bill and its one line. */
async function billed(supplierId: string, quantity: string, unitCost: string): Promise<{ id: string; number: string; receiptId: string; receiptLineId: string; lineId: string }> {
  const order = await saveOrderDraft(as.owner, null, { date: "2026-11-02", supplierId, warehouseId: mainWarehouse, lines: [{ itemId: helmet, quantity, unitCost }] });
  await submitOrder(as.owner, order.id);
  const placed = await getOrder(as.owner, order.id);
  const note = await saveReceiptDraft(as.warehouse_manager, null, order.id, { date: "2026-11-03", lines: placed!.lines.map((line) => ({ orderLineId: line.id, quantity: line.quantity.toFixed() })) });
  await postReceipt(as.warehouse_manager, note.id);
  const [{ id: receiptLineId }] = await admin<{ id: string }[]>`select id from public.goods_receipt_lines where tenant_id = ${tenantA} and receipt_id = ${note.id}`;
  const draft = await saveBillDraft(as.accountant, null, { date: "2026-11-04", supplierId, branchId: mainBranch, supplierInvoiceNo: `INV-${(invoiceNo += 1)}`, goods: [{ receiptLineId, quantity, unitPrice: unitCost }] });
  const { number } = await postBill(as.accountant, draft.id);
  const [{ id: lineId }] = await admin<{ id: string }[]>`select id from public.supplier_bill_lines where tenant_id = ${tenantA} and bill_id = ${draft.id}`;
  return { id: draft.id, number, receiptId: note.id, receiptLineId, lineId };
}
const payment = (supplierId: string, over: Partial<RawPayment>): RawPayment => ({ date: PAID, supplierId, branchId: mainBranch, accountId: bank, amount: "0", ...over });
async function paid(raw: RawPayment, who: TenantContext = as.accountant): Promise<{ id: string; number: string }> {
  const { id, updatedAt } = await savePaymentDraft(who, null, raw);
  return { id, ...(await postPayment(who, id, updatedAt)) };
}
const refund = (over: Partial<Parameters<typeof recordRefund>[1]>) => ({ key: randomUUID(), date: PAID, supplierId: other, branchId: mainBranch, accountId: cash, lines: [], ...over });

describe.skipIf(!hasDb)("the supplier side: cheques issued, opening bills and money back", { timeout: 600_000 }, () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${mainBranch}, ${tenantA}, 'Main', ${userIds.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${mainWarehouse}, ${tenantA}, ${mainBranch}, 'Main store', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: scopedId, email: scoped.email, role: "accountant", branch_ids: [mainBranch], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: otherOwner.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, strn, tax_rates_confirmed_at, accounts_template, completed_by) values (${tenantA}, true, '1234567890123', now(), 'trading', ${userIds.owner})`;
    await admin`select app.seed_tax_defaults(${tenantA}, ${userIds.owner})`;
    await setBaseCurrency(as.owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(as.owner, "trading");
    await openFiscalYear(as.owner, { month: "7", year: "2026" });
    const account = async (code: string) => (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = ${code}`)[0].id;
    cash = await account("1111");
    bank = (await addAccount(as.owner, { parentId: await account("1120"), name: "Meezan current account", code: "", kind: "account" })).id;
    const piece = (await addUnit(as.owner, { code: "pc", name: "Piece" })).id;
    helmet = (await createItem(as.owner, { code: "HL-1", name: "Helmet", unit: piece, defaultPrice: "1500" })).id;
    supplier = (await createParty(as.owner, "supplier", { name: "Lahore Parts", code: "LP", supplierType: "aop" })).id;
    other = (await createParty(as.owner, "supplier", { name: "Sialkot Gear", code: "SG", supplierType: "aop" })).id;
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 240_000);

  it("the new chart account is in the starting chart, locked", async () => {
    const [row] = await admin<{ name: string; is_control: boolean; type: string }[]>`select name, is_control, type from public.accounts where tenant_id = ${tenantA} and code = '2160'`;
    expect(row).toEqual({ name: "Cheques issued, not yet presented", is_control: true, type: "liability" });
  });

  it("a post-dated cheque: the supplier is paid when it is handed over, the bank when the bank pays it", async () => {
    const bill = await billed(supplier, "4", "1000");
    // A cheque is drawn on a bank account, not cash.
    await expect(savePaymentDraft(as.accountant, null, payment(supplier, { accountId: cash, amount: "4000", method: "cheque", chequeNumber: "000123", chequeDate: CHEQUE_DATE }))).rejects.toThrow("A cheque is drawn on a bank account");
    await expect(savePaymentDraft(as.accountant, null, payment(supplier, { amount: "4000", method: "cheque", chequeDate: CHEQUE_DATE }))).rejects.toThrow("Enter the cheque's number.");
    const draft = await savePaymentDraft(as.accountant, null, payment(supplier, { amount: "4000", method: "cheque", chequeNumber: "000123", chequeDate: CHEQUE_DATE, allocations: [{ billId: bill.id, amount: "4000" }] }));
    // Step 26's own posting refuses it: it would take the money out of the bank on the day the cheque was handed over.
    expect(await codeOf(as.accountant, sql`select app.post_supplier_payment(${draft.id}::uuid)`)).toBe("SE274");
    expect(await postPayment(as.accountant, draft.id, draft.updatedAt)).toEqual({ number: "PV-2627-00001" });
    const issued = await getPayment(as.auditor, draft.id);
    expect(issued!.cheque).toMatchObject({ number: "000123", date: CHEQUE_DATE, status: "issued" });
    expect(await journalOf(issued!.journalId)).toEqual(["2110: 4000 / 0", "2160: 0 / 4000"]);
    expect([await held("ap"), await held("cheques_issued"), await inBank()]).toEqual(["0.00", "4000.00", "0.00"]);
    // The register lists it, waiting for the bank.
    const waiting = await listCheques(as.auditor, readChequeFilter({}));
    expect(waiting.rows.map((row) => `${row.chequeNumber} ${row.chequeDate} ${row.supplierName} ${row.amount.toFixed(2)} ${row.status}`)).toEqual([`000123 ${CHEQUE_DATE} Lahore Parts 4000.00 issued`]);
    expect([waiting.waiting.toFixed(2), waiting.books?.toFixed(2)]).toEqual(["4000.00", "4000.00"]);
    expect((await listCheques(as.auditor, readChequeFilter({ status: "cleared" }))).rows).toEqual([]);
    expect((await listCheques(as.auditor, readChequeFilter({ supplier: other }))).rows).toEqual([]);
    // Not before the date on the cheque; not by the auditor or another company.
    await expect(clearCheque(as.accountant, draft.id, { date: "2026-11-24" })).rejects.toThrow("The cheque is dated 25-11-2026. The bank cannot pay it before that day.");
    expect(await codeOf(as.accountant, sql`select app.clear_supplier_cheque(${draft.id}::uuid, '2026-11-24'::date)`)).toBe("SE272");
    await expect(clearCheque(as.auditor, draft.id, { date: "2026-11-26" })).rejects.toThrow("Only an owner or an accountant can pay suppliers.");
    expect(await codeOf(as.auditor, sql`select app.clear_supplier_cheque(${draft.id}::uuid, '2026-11-26'::date)`)).toBe("42501");
    expect(await codeOf(otherOwner, sql`select app.clear_supplier_cheque(${draft.id}::uuid, '2026-11-26'::date)`)).toBe("SE235");
    // A locked month refuses it.
    const november = (await listFiscalPeriods(as.owner)).find((p) => p.startsOn === "2026-11-01")!;
    await setPeriodLocked(as.owner, november.id, true);
    await expect(clearCheque(as.accountant, draft.id, { date: "2026-11-26" })).rejects.toThrow("locked");
    await setPeriodLocked(as.owner, november.id, false);
    // The bank pays it on the 26th: then the money leaves the bank.
    await clearCheque(as.accountant, draft.id, { date: "2026-11-26" });
    const cleared = await getPayment(as.accountant, draft.id);
    expect(cleared!.cheque).toMatchObject({ status: "cleared", clearedOn: "2026-11-26" });
    expect(await journalOf(cleared!.cheque!.clearanceJournalId)).toEqual(["2160: 4000 / 0", expect.stringMatching(/^112\d: 0 \/ 4000$/)]);
    expect([await held("cheques_issued"), await inBank()]).toEqual(["0.00", "-4000.00"]);
    // Bank reconciliation offers the bank's line, on the day the bank paid, with the cheque's number.
    const books = await withTenant(as.owner.userId, tenantA, (tx) => selectUnmatchedBooks(tx, tenantA, bank));
    expect(books.map((line) => `${line.date} ${line.amount.toFixed(2)} ${line.chequeNumber}`)).toEqual(["2026-11-26 -4000.00 000123"]);
    // A cheque the bank paid is never stopped, and its payment never cancelled.
    await expect(stopCheque(as.accountant, draft.id, { date: "2026-11-27", reason: "Changed our mind" })).rejects.toThrow("The bank has paid this cheque, so it cannot be stopped.");
    expect(await codeOf(as.accountant, sql`select app.stop_supplier_cheque(${draft.id}::uuid, '2026-11-27'::date, 'Changed our mind')`)).toBe("SE273");
    expect(await codeOf(as.accountant, sql`select app.cancel_supplier_payment(${draft.id}::uuid, '2026-11-27'::date, 'Changed our mind')`)).toBe("SE273");
    await expect(cancelPayment(as.accountant, draft.id, { date: "2026-11-27", reason: "Changed our mind" })).rejects.toThrow("The bank has paid this payment's cheque");
    await expect(clearCheque(as.accountant, draft.id, { date: "2026-11-27" })).rejects.toThrow("This cheque is already cleared.");
    // Its life is written by the database only, and audited.
    expect(await codeOf(as.accountant, sql`update public.supplier_cheques set status = 'issued' where payment_id = ${draft.id}`)).toBe("42501");
    const audited = await admin<{ action: string }[]>`select action from public.audit_log where tenant_id = ${tenantA} and entity = 'supplier_payment' and entity_id = ${draft.id} order by at, id`;
    expect(audited.map((row) => row.action)).toEqual(["supplier_payment.create", "supplier_payment.post", "supplier_cheque.clear"]);
  });

  it("a cheque stopped before the bank paid it cancels its payment: the supplier is owed again", async () => {
    const bill = await billed(supplier, "2", "1000");
    const done = await paid(payment(supplier, { amount: "2000", method: "cheque", chequeNumber: "000124", chequeDate: "2026-11-30", allocations: [{ billId: bill.id, amount: "2000" }] }));
    expect([await held("ap"), await held("cheques_issued")]).toEqual(["0.00", "2000.00"]);
    await expect(stopCheque(as.accountant, done.id, { date: "2026-11-12", reason: "x" })).rejects.toThrow("Say why the cheque was stopped");
    await expect(stopCheque(as.warehouse_manager, done.id, { date: "2026-11-12", reason: "Lost in post" })).rejects.toThrow("Only an owner or an accountant can pay suppliers.");
    await stopCheque(as.accountant, done.id, { date: "2026-11-12", reason: "Lost in post" });
    const stopped = await getPayment(as.accountant, done.id);
    expect(stopped).toMatchObject({ status: "cancelled", cancelledOn: "2026-11-12", cancelReason: "Lost in post" });
    expect(stopped!.cheque).toMatchObject({ status: "stopped", stoppedOn: "2026-11-12", stopReason: "Lost in post" });
    expect([await held("ap"), await held("cheques_issued"), await inBank()]).toEqual(["2000.00", "0.00", "-4000.00"]);
    await expect(clearCheque(as.accountant, done.id, { date: "2026-12-01" })).rejects.toThrow("This cheque was stopped.");
    expect((await listCheques(as.auditor, readChequeFilter({ status: "stopped" }))).rows.map((row) => row.chequeNumber)).toEqual(["000124"]);
    // The bank account is not archived while a cheque drawn on it waits for the bank.
    const [{ id: heading }] = await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = '1120'`;
    const spare = (await addAccount(as.owner, { parentId: heading, name: "Spare bank", code: "", kind: "account" })).id;
    const waiting = await paid(payment(supplier, { accountId: spare, amount: "10", method: "cheque", chequeNumber: "000125", chequeDate: "2026-11-30" }));
    expect(await codeOf(as.owner, sql`update public.accounts set archived_at = now(), archived_by = ${userIds.owner} where id = ${spare}`)).toBe("SE286");
    await stopCheque(as.accountant, waiting.id, { date: "2026-11-12", reason: "Written in error" });
    const stops = await admin<{ n: number }[]>`select count(*)::int as n from public.audit_log where tenant_id = ${tenantA} and action = 'supplier_cheque.stop' and entity_id = ${waiting.id}`;
    expect(stops[0].n).toBe(1);
    // Pay it again, by transfer, to leave nothing owed for what follows.
    await paid(payment(supplier, { amount: "2000", allocations: [{ billId: bill.id, amount: "2000" }] }));
    expect(await held("ap")).toBe("0.00");
  });

  it("pays bills brought in with the opening balances, and the reports show them paid", async () => {
    await startOpening(as.owner, { date: OPENING });
    await addOpenDocument(as.owner, "payable", { party: "LP", documentNumber: "OLD-7", documentDate: "2026-06-10", amount: "30000" });
    await addOpenDocument(as.owner, "payable", { party: "LP", documentNumber: "OLD-8", documentDate: "2026-06-20", amount: "5000" });
    await postOpening(as.owner);
    const openingOwed = await listOpeningOwed(as.accountant, supplier);
    expect(openingOwed.map((row) => `${row.number} ${row.owed.toFixed(2)}`)).toEqual(["OLD-7 30000.00", "OLD-8 5000.00"]);
    const [old7, old8] = openingOwed;
    // A member kept to some branches neither sees nor pays them.
    expect(await listOpeningOwed(scoped, supplier)).toEqual([]);
    await expect(savePaymentDraft(scoped, null, payment(supplier, { amount: "100", openingAllocations: [{ openingId: old7.openingId, amount: "100" }] }))).rejects.toThrow("only someone who works in every branch can pay them");
    // Not more than is owed on it, nor more than the payment.
    await expect(savePaymentDraft(as.accountant, null, payment(supplier, { amount: "40000", openingAllocations: [{ openingId: old7.openingId, amount: "30000.01" }] }))).rejects.toThrow("Opening bill OLD-7: 30000.00 is still owed on it");
    await expect(savePaymentDraft(as.accountant, null, payment(supplier, { amount: "20000", openingAllocations: [{ openingId: old7.openingId, amount: "25000" }] }))).rejects.toThrow("25000.00 is set against opening bills, more than is left: 20000.00.");
    // 25,000 of OLD-7 paid, by transfer; 1,000 left over as an advance.
    const draft = await savePaymentDraft(as.accountant, null, payment(supplier, { amount: "26000", openingAllocations: [{ openingId: old7.openingId, amount: "25000" }] }));
    const posted = await postPayment(as.accountant, draft.id, draft.updatedAt);
    const done = await getPayment(as.auditor, draft.id);
    expect(done!.openingSettlements.map((line) => `${line.number} ${line.amount.toFixed(2)} ${line.appliedOn}`)).toEqual([`OLD-7 25000.00 ${PAID}`]);
    expect([done!.settled.toFixed(2), done!.advance.toFixed(2)]).toEqual(["25000.00", "1000.00"]);
    // Step 26's journal leaves it as an advance, and a journal of its own sets it against the opening bill.
    expect(await journalOf(done!.journalId)).toEqual(["1210: 26000 / 0", expect.stringMatching(/^112\d: 0 \/ 26000$/)]);
    const [{ journal_id: settledJournal }] = await admin<{ journal_id: string }[]>`select journal_id from public.supplier_opening_settlements where tenant_id = ${tenantA} and payment_id = ${draft.id}`;
    expect(await journalOf(settledJournal)).toEqual(["2110: 25000 / 0", "1210: 0 / 25000"]);
    expect((await listOpeningOwed(as.accountant, supplier)).map((row) => `${row.number} ${row.owed.toFixed(2)}`)).toEqual(["OLD-7 5000.00", "OLD-8 5000.00"]);
    // Aged payables: the opening bill shows what is still owed, and agrees with the books.
    const filter = { from: "2026-07-01", to: "2026-12-01", branchId: null, supplierId: supplier };
    const aged = show(await getPurchaseReport(as.auditor, "aged-payables", filter));
    expect(aged.filter((row) => row.startsWith("Opening:"))).toEqual([expect.stringMatching(/^Opening: OLD-7 \| 10-06-2026 \| .*5000\.00 \|/), expect.stringMatching(/^Opening: OLD-8 \| 20-06-2026 \| .*5000\.00 \|/)]);
    expect(aged.find((row) => row.startsWith("Difference"))).toMatch(/\| 0\.00$/);
    // The supplier statement: the payment brings what is owed down by all of it.
    const statement = show(await getPurchaseReport(as.auditor, "supplier-statement", filter));
    expect(statement.find((row) => row.includes(posted.number))).toMatch(/26000\.00/);
    expect(statement.at(-1)).toMatch(/9000\.00$/);
    // The advance left is set against OLD-8 later; not by more than is left.
    await expect(applyAdvanceToOpening(as.accountant, draft.id, { date: "2026-11-11", allocations: [{ openingId: old8.openingId, amount: "1000.01" }] })).rejects.toThrow("more than is left of the advance");
    expect(await applyAdvanceToOpening(as.accountant, draft.id, { date: "2026-11-11", allocations: [{ openingId: old8.openingId, amount: "1000" }] })).toEqual({ bills: 1 });
    expect((await getPayment(as.accountant, draft.id))!.advance.toFixed(2)).toBe("0.00");
    // Not into a locked month.
    const november = (await listFiscalPeriods(as.owner)).find((p) => p.startsOn === "2026-11-01")!;
    await setPeriodLocked(as.owner, november.id, true);
    expect(await codeOf(as.accountant, sql`select app.settle_supplier_opening(${draft.id}::uuid, '2026-11-11'::date, ${JSON.stringify([{ opening_balance_id: old8.openingId, amount: "1" }])}::jsonb)`)).not.toBeUndefined();
    await setPeriodLocked(as.owner, november.id, false);
    // Written past the app: more than is left of the payment is refused.
    expect(await codeOf(as.accountant, sql`select app.settle_supplier_opening(${draft.id}::uuid, '2026-11-11'::date, ${JSON.stringify([{ opening_balance_id: old8.openingId, amount: "1" }])}::jsonb)`)).toBe("SE277");
    // The opening balances are not reversed while a payment stands against them.
    await expect(reverseOpening(as.owner)).rejects.toThrow();
    expect(await codeOf(as.owner, sql`update public.opening_entries set status = 'draft' where tenant_id = ${tenantA}`)).toBeDefined();
    // Cancelling the payment reverses all of it: the opening bills are owed again in full.
    await cancelPayment(as.accountant, draft.id, { date: "2026-11-12", reason: "Paid the wrong supplier" });
    expect((await listOpeningOwed(as.accountant, supplier)).map((row) => `${row.number} ${row.owed.toFixed(2)}`)).toEqual(["OLD-7 30000.00", "OLD-8 5000.00"]);
    expect([await held("ap"), await held("supplier_advances")]).toEqual(["35000.00", "0.00"]);
  });

  it("money back from a supplier: what is left of an advance or a return's credit comes back, and no more", async () => {
    // 5,000 paid ahead to Sialkot Gear.
    const advance = await paid(payment(other, { accountId: cash, amount: "5000" }));
    // Goods billed at 3,000, paid in full, then 1 of 3 sent back: 1,000 is owed back to us.
    const bill = await billed(other, "3", "1000");
    await paid(payment(other, { accountId: cash, amount: "3000", allocations: [{ billId: bill.id, amount: "3000" }] }));
    const back = await saveReturnDraft(as.accountant, null, { date: PAID, receiptId: bill.receiptId, reason: "Cracked", lines: [{ receiptLineId: bill.receiptLineId, billLineId: bill.lineId, quantity: "1" }] });
    const returned = { id: back.id, ...(await postReturn(as.accountant, back.id, back.updatedAt)) };
    const sources = await listRefundSources(as.accountant, other, mainBranch);
    expect(sources.map((row) => `${row.kind} ${row.number} ${row.left.toFixed(2)}`)).toEqual([`return ${returned.number} 1000.00`, `payment ${advance.number} 5000.00`]);
    // Not more than is left; not by the auditor; not into another company.
    await expect(recordRefund(as.accountant, refund({ lines: [{ kind: "payment", id: advance.id, amount: "5000.01" }] }))).rejects.toThrow(`${advance.number}: 5000.00 is left of it`);
    expect(
      await codeOf(as.accountant, sql`select app.record_supplier_refund(${randomUUID()}::uuid, ${PAID}::date, ${other}::uuid, ${mainBranch}::uuid, ${cash}::uuid, null, null, ${JSON.stringify([{ return_id: returned.id, amount: "1000.01" }])}::jsonb)`),
    ).toBe("SE278");
    await expect(recordRefund(as.auditor, refund({ lines: [{ kind: "payment", id: advance.id, amount: "1" }] }))).rejects.toThrow("Only an owner or an accountant can record money back");
    expect(await codeOf(otherOwner, sql`select app.record_supplier_refund(${randomUUID()}::uuid, ${PAID}::date, ${other}::uuid, ${mainBranch}::uuid, ${cash}::uuid, null, null, ${JSON.stringify([{ payment_id: advance.id, amount: "1" }])}::jsonb)`)).toBe("SE279");
    // 2,000 of the advance and the 1,000 owed back come back in cash.
    const key = randomUUID();
    const done = await recordRefund(as.accountant, refund({ key, reference: "Cash slip 9", lines: [{ kind: "payment", id: advance.id, amount: "2000" }, { kind: "return", id: returned.id, amount: "1000" }] }));
    expect(done).toEqual({ id: key, number: "RS-2627-00001" });
    // One payment named twice, in two spellings, is refused: it would be taken back twice.
    expect(
      await codeOf(as.accountant, sql`select app.record_supplier_refund(${randomUUID()}::uuid, ${PAID}::date, ${other}::uuid, ${mainBranch}::uuid, ${cash}::uuid, null, null,
        ${JSON.stringify([{ payment_id: advance.id, amount: "3000" }, { payment_id: advance.id.toUpperCase(), amount: "3000" }])}::jsonb)`),
    ).toBe("SE279");
    // The same form sent twice records it once.
    expect(await recordRefund(as.accountant, refund({ key, lines: [{ kind: "payment", id: advance.id, amount: "2000" }] }))).toEqual({ id: key, number: "RS-2627-00001" });
    const recorded = await getRefund(as.auditor, key);
    expect(recorded).toMatchObject({ status: "posted", amount: expect.anything(), reference: "Cash slip 9" });
    expect(recorded!.amount.toFixed(2)).toBe("3000.00");
    expect(await journalOf(recorded!.journalId)).toEqual(["1111: 3000 / 0", "1210: 0 / 2000", "2110: 0 / 1000"]);
    expect((await listRefundSources(as.accountant, other, mainBranch)).map((row) => `${row.number} ${row.left.toFixed(2)}`)).toEqual([`${advance.number} 3000.00`]);
    expect((await getPayment(as.accountant, advance.id))!.advance.toFixed(2)).toBe("3000.00");
    // What was given back cannot then be set against a bill: Step 26's own function is refused past what is left.
    const later = await billed(other, "4", "1000");
    await expect(applyAdvance(as.accountant, advance.id, { date: "2026-11-11", allocations: [{ billId: later.id, amount: "3000.01" }] })).rejects.toThrow();
    expect(await codeOf(as.accountant, sql`select app.apply_supplier_advance(${advance.id}::uuid, '2026-11-11'::date, ${JSON.stringify([{ bill_id: later.id, amount: "4000" }])}::jsonb)`)).toBe("SE277");
    // The payment it came back from is not cancelled while the money back stands.
    await expect(cancelPayment(as.accountant, advance.id, { date: "2026-11-12", reason: "Entered twice" })).rejects.toThrow("Cancel that money back first");
    // The supplier statement shows it.
    const statement = show(await getPurchaseReport(as.auditor, "supplier-statement", { from: "2026-11-01", to: "2026-12-01", branchId: null, supplierId: other }));
    expect(statement.some((row) => row.includes("Money back RS-2627-00001"))).toBe(true);
    // Cancelled by reversal: what it took back is left again.
    await expect(cancelRefund(as.accountant, key, { date: "2026-11-09", reason: "Entered by mistake" })).rejects.toThrow("It cannot be cancelled before that day.");
    await cancelRefund(as.accountant, key, { date: "2026-11-12", reason: "Entered by mistake" });
    const cancelled = await getRefund(as.accountant, key);
    expect(cancelled).toMatchObject({ status: "cancelled", cancelledOn: "2026-11-12" });
    expect(await journalOf(cancelled!.reversalJournalId)).toEqual(["1111: 0 / 3000", "1210: 2000 / 0", "2110: 1000 / 0"]);
    expect((await listRefundSources(as.accountant, other, mainBranch)).map((row) => `${row.number} ${row.left.toFixed(2)}`)).toEqual([`${returned.number} 1000.00`, `${advance.number} 5000.00`]);
    await expect(cancelRefund(as.accountant, key, { date: "2026-11-12", reason: "Again" })).rejects.toThrow("already cancelled");
    // Never written by the app, nor changed.
    expect(await codeOf(as.owner, sql`update public.supplier_refunds set note = 'x' where id = ${key}`)).toBe("42501");
    expect(await codeOf(as.owner, sql`delete from public.supplier_refund_sources where refund_id = ${key}`)).toBe("42501");
    // In a locked month, nothing is recorded.
    const november = (await listFiscalPeriods(as.owner)).find((p) => p.startsOn === "2026-11-01")!;
    await setPeriodLocked(as.owner, november.id, true);
    await expect(recordRefund(as.accountant, refund({ lines: [{ kind: "payment", id: advance.id, amount: "1" }] }))).rejects.toThrow("locked");
    await setPeriodLocked(as.owner, november.id, false);
  });

  it("another company sees none of it", async () => {
    expect((await listCheques(otherOwner, readChequeFilter({ status: "all" }))).rows).toEqual([]);
    expect(await withTenant(ownerB, tenantB, (tx) => tx.execute(sql`select 1 from public.supplier_refunds union all select 1 from public.supplier_opening_settlements union all select 1 from public.supplier_cheques`))).toHaveLength(0);
  });
});
