import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import Decimal from "decimal.js";
import { closeDb } from "@/db";
import { recordWriteOff } from "@/modules/bad-debts/commands";
import { openForWriteOff } from "@/modules/bad-debts/queries";
import { approveCommission, payCommission } from "@/modules/commission-ledger/commands";
import { getRefundable } from "@/modules/customer-refunds/queries";
import { recordCustomerRefund } from "@/modules/customer-refunds/commands";
import { recordDailyExpense } from "@/modules/daily-expenses/commands";
import { getDailyChoices } from "@/modules/daily-expenses/queries";
import { postManualJournal, saveDraft as saveJournalDraft } from "@/modules/manual-journals/commands";
import { postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import { recordMoneyInOut } from "@/modules/money-in-out/commands";
import { listOtherAccounts } from "@/modules/money-in-out/queries";
import { receiveBranchTransfer, sendBranchTransfer } from "@/modules/branch-transfers/commands";
import { saveEmployee, setPay } from "@/modules/payroll/commands";
import { approveRun, payRun, reviewRun, workOutRun } from "@/modules/payroll-runs/commands";
import { clearCheque as clearIssuedCheque, postPayment, savePaymentDraft } from "@/modules/supplier-payments/commands";
import type { MemberRole, TenantContext } from "@/modules/tenant/rules";
import { adminSql } from "../../tests/support/admin-db";
import { assertSafeDatabase, PERF_COMPANY } from "./seed";

// What the speed check (docs/later/speed-check.md) adds to the performance company, after
// `npm run perf:seed` has finished: everything built since Step 50 that fills a list or a report,
// through the app's own commands, day by day over the same months. Daily expenses, money in and
// out, manual journals, goods sent between branches, cheques issued to suppliers (some cleared),
// payroll for every month, bad debts written off, money paid back to customers, and commission
// approved and paid. It also adds the two members the timings are taken as besides the owner: an
// accountant, and an accountant limited to the Karachi branch. `npm run perf:extras`; it runs
// once (a second run finds its own mark and stops).

const FIRST_DAY = "2026-07-01";
const shift = (iso: string, days: number) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + days)).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}

const say = (line: string) => {
  console.log(line);
  if (process.env.PERF_LOG) appendFileSync(process.env.PERF_LOG, `${new Date().toISOString().slice(11, 19)} ${line}\n`);
};

export async function seedPerfExtras(log: (line: string) => void = say): Promise<string[]> {
  assertSafeDatabase();
  const sql = adminSql();
  const failures = new Map<string, { count: number; first: string }>();
  const attempt = async (step: string, run: () => Promise<unknown>) => {
    try {
      await run();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : String(error);
      const seen = failures.get(step) ?? { count: 0, first: message };
      seen.count += 1;
      failures.set(step, seen);
      return false;
    }
  };
  try {
    const [tenant] = await sql<{ id: string; created_by: string }[]>`select id, created_by from public.tenants where name = ${PERF_COMPANY}`;
    if (!tenant) throw new Error("There is no performance company. Run npm run perf:seed first.");
    const tenantId = tenant.id;
    await sql`create table if not exists perf_seed.extras (tenant_id uuid primary key, finished_at timestamptz)`;
    if ((await sql`select 1 from perf_seed.extras where tenant_id = ${tenantId}`).length > 0) return ["The extras are already in the performance company."];
    const as = (userId: string, role: MemberRole, branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@perf.sahulaterp.test`, tenantId, tenantName: PERF_COMPANY, role, branchIds });
    const owner = as(tenant.created_by, "owner");
    const [{ last }] = await sql<{ last: string }[]>`select max(journal_date)::text as last from public.journals where tenant_id = ${tenantId}`;
    const lastDay = last;
    const days = daysBetween(FIRST_DAY, lastDay) + 1;

    // ── The two members the timings are taken as besides the owner ──────────────────────────────
    const branches = await sql<{ id: string; name: string }[]>`select id, name from public.branches where tenant_id = ${tenantId} order by name`;
    const karachi = branches.find((b) => b.name === "Karachi")!.id;
    const accountantId = randomUUID();
    const branchAccountantId = randomUUID();
    await sql`insert into public.memberships ${sql([
      { tenant_id: tenantId, user_id: accountantId, email: as(accountantId, "accountant").email, role: "accountant", branch_ids: null, created_by: owner.userId },
      { tenant_id: tenantId, user_id: branchAccountantId, email: `branch-${as(branchAccountantId, "accountant").email}`, role: "accountant", branch_ids: [karachi], created_by: owner.userId },
    ])}`;
    const accountant = as(accountantId, "accountant");

    const warehouses = await sql<{ id: string; branch_id: string }[]>`select id, branch_id from public.warehouses where tenant_id = ${tenantId} order by name`;
    const items = await sql<{ code: string }[]>`select code from public.items where tenant_id = ${tenantId} order by code`;
    const [{ id: cash }] = await sql<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantId} and code = '1111'`;
    const [{ id: bank }] = await sql<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantId} and name = 'Meezan Bank current account'`;
    const choices = await getDailyChoices(owner);
    const expenseAccounts = choices.expenseAccounts.map((a) => a.id);
    const otherIn = (await listOtherAccounts(owner, "in")).filter((a) => a.type === "equity" || a.type === "liability" || a.type === "income");
    const otherOut = (await listOtherAccounts(owner, "out")).filter((a) => a.type === "equity" || a.type === "asset" || a.type === "liability");
    const journalAccounts = expenseAccounts.slice(0, 6);

    // ── Payroll: sixty people on the books from the first day ───────────────────────────────────
    const employees: string[] = [];
    for (let n = 1; n <= 60; n += 1) {
      await attempt("employee", async () => {
        const { id } = await saveEmployee(owner, null, { code: `E-${String(n).padStart(3, "0")}`, name: `Employee ${n}`, province: n % 2 ? "sindh" : "punjab", payBasis: "monthly", joinedOn: FIRST_DAY, branchId: branches[n % 2].id });
        await setPay(owner, id, { component: "basic", amount: String(40_000 + (n % 12) * 5_000), effectiveFrom: FIRST_DAY });
        employees.push(id);
      });
    }

    // ── Day by day ─────────────────────────────────────────────────────────────────────────────
    let sent = 0;
    for (let index = 0; index < days; index += 1) {
      const date = shift(FIRST_DAY, index);
      const dice = random(9000 + index);
      // Small spending at the counter: fuel, tea, rickshaw, a dozen or so a day.
      for (let n = 0; n < 15; n += 1) {
        await attempt("daily expense", () => recordDailyExpense(owner, { date, whatForId: dice.pick(expenseAccounts), amount: String(dice.int(2, 80) * 50), paidFromId: dice.next() < 0.8 ? cash : bank, branchId: dice.pick(branches).id }));
      }
      // Money the owner puts in or takes out, and a loan now and then.
      for (let n = 0; n < 2; n += 1) {
        const out = dice.next() < 0.5;
        const other = dice.pick(out ? otherOut : otherIn);
        if (other) await attempt("money in or out", () => recordMoneyInOut(owner, { direction: out ? "out" : "in", date, moneyAccountId: dice.next() < 0.5 ? cash : bank, otherAccountId: other.id, amount: String(dice.int(10, 500) * 1000), party: "Owner", reference: "", memo: "" }));
      }
      // A manual journal or two: accruals and corrections.
      for (let n = 0; n < 2; n += 1) {
        const amount = String(dice.int(1, 200) * 100);
        await attempt("manual journal", async () => {
          const { id } = await saveJournalDraft(owner, null, { date, memo: "Accrual", branchId: "", lines: [{ accountId: dice.pick(journalAccounts), description: "", debit: amount, credit: "" }, { accountId: cash, description: "", debit: "", credit: amount }] });
          await postManualJournal(owner, id);
        });
      }
      // Goods sent between the branches, received two days on.
      for (let n = 0; n < 2; n += 1) {
        const from = warehouses[n % 2];
        const to = warehouses[(n + 1) % 2];
        const key = randomUUID();
        const lines = Array.from({ length: dice.int(2, 6) }, () => dice.pick(items).code).filter((code, at, all) => all.indexOf(code) === at).map((itemCode) => ({ itemCode, quantity: String(dice.int(5, 30)) }));
        const ok = await attempt("branch transfer", () => sendBranchTransfer(owner, { key, date, fromWarehouseId: from.id, toWarehouseId: to.id, note: "Lorry", lines }));
        const arrives = shift(date, 2);
        if (ok && arrives <= lastDay && dice.next() < 0.95) await attempt("branch transfer received", () => receiveBranchTransfer(owner, key, arrives));
        if (ok) sent += 1;
      }
      // Payroll on the last day of each month.
      if (shift(date, 1).slice(8, 10) === "01" && employees.length > 0) {
        await attempt("payroll run", async () => {
          const worked = (await workOutRun(owner, `${date.slice(0, 8)}01`)) as { id?: string };
          if (!worked.id) throw new Error(`payroll: ${JSON.stringify(worked).slice(0, 150)}`);
          await reviewRun(owner, worked.id);
          await approveRun(accountant, worked.id);
          await payRun(accountant, worked.id, { date, accountId: bank });
        });
      }
      if (index % 15 === 0) log(`extras: ${date}`);
    }

    // ── Cheques issued: the bills the seed left unpaid, paid by cheque; those older than a fortnight cleared ──
    const unpaid = await sql<{ id: string; supplier_id: string; branch_id: string; payable: string; due: string }[]>`
      select b.id, b.supplier_id, b.branch_id, b.payable::text, (b.bill_date + 30)::text as due from public.supplier_bills b
      where b.tenant_id = ${tenantId} and b.status = 'posted'
        and not exists (select 1 from public.supplier_payment_allocations a where a.tenant_id = b.tenant_id and a.bill_id = b.id)
        and b.bill_date + 30 <= ${lastDay}::date
      order by b.bill_date`;
    let cheques = 0;
    for (const bill of unpaid) {
      await attempt("cheque issued", async () => {
        const draft = await savePaymentDraft(owner, null, { method: "cheque", chequeNumber: String(50_000_000 + cheques), chequeDate: bill.due, date: bill.due, supplierId: bill.supplier_id, branchId: bill.branch_id, accountId: bank, amount: bill.payable, allocations: [{ billId: bill.id, amount: bill.payable }] });
        await postPayment(owner, draft.id, draft.updatedAt);
        cheques += 1;
        const clears = shift(bill.due, 7);
        if (clears <= shift(lastDay, -14)) await clearIssuedCheque(owner, draft.id, { date: clears });
      });
    }

    // ── Bad debts: one invoice in four of those left unpaid ninety days and more, written off ──
    const old = await sql<{ customer_id: string; document_date: string }[]>`
      select distinct on (d.customer_id) d.customer_id, d.document_date::text from public.sales_documents d
      where d.tenant_id = ${tenantId} and d.kind = 'invoice' and d.status = 'submitted' and d.document_date <= ${shift(lastDay, -90)}::date
        and not exists (select 1 from public.receipt_allocations a where a.tenant_id = d.tenant_id and a.invoice_id = d.id)
      order by d.customer_id, d.document_date`;
    let writtenOff = 0;
    for (const [at, row] of old.entries()) {
      if (at % 4 !== 0) continue;
      await attempt("write-off", async () => {
        const open = (await openForWriteOff(owner, row.customer_id)).filter((t) => t.kind === "invoice" && t.date <= shift(lastDay, -90));
        if (open.length === 0) return;
        await recordWriteOff(owner, { customerId: row.customer_id, date: shift(open[0].date, 95), reason: "Shop closed", amounts: { [open[0].id]: open[0].outstanding.toFixed(2) } });
        writtenOff += 1;
      });
    }

    // ── Money paid back: customers left with credit after goods came back ───────────────────────
    const credited = await sql<{ customer_id: string }[]>`select distinct customer_id from public.sales_documents where tenant_id = ${tenantId} and kind = 'credit_note' and status = 'submitted' order by customer_id limit 300`;
    let refunds = 0;
    for (const row of credited) {
      await attempt("refund", async () => {
        let sources = await getRefundable(owner, row.customer_id);
        if (sources.length === 0) {
          // No credit left by goods that came back: an advance paid in, part of it paid back later.
          const paidIn = shift(lastDay, -refunds - 20);
          const { id } = await saveReceiptDraft(owner, null, { date: paidIn, customerId: row.customer_id, method: "cash", accountId: cash, amount: "10000.00", chequeNumber: "", chequeBank: "", chequeDate: "", allocations: [] });
          await postReceipt(owner, id);
          sources = (await getRefundable(owner, row.customer_id)).map((s) => ({ ...s, left: s.left.div(2) }));
        }
        const left = sources.reduce((sum, s) => sum.plus(s.left), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_DOWN);
        if (left.lte(0)) return;
        const latest = sources.map((s) => s.date).sort().at(-1)!;
        await recordCustomerRefund(owner, { customerId: row.customer_id, date: shift(latest, 3) <= lastDay ? shift(latest, 3) : lastDay, accountId: cash, amount: left.toFixed(2), reference: "", memo: "" });
        refunds += 1;
      });
    }

    // ── Commission: half the salespeople approved and paid on the last day ──────────────────────
    const sellers = await sql<{ user_id: string }[]>`select user_id from public.memberships where tenant_id = ${tenantId} and role = 'salesperson' order by user_id limit 20`;
    let paidOut = 0;
    for (const seller of sellers) {
      await attempt("commission paid", async () => {
        const ids = (await sql<{ id: string }[]>`select id from public.commission_accruals where tenant_id = ${tenantId} and user_id = ${seller.user_id} and released > paid and approved_at is null order by id`).map((r) => r.id);
        for (let from = 0; from < ids.length; from += 1000) await approveCommission(owner, ids.slice(from, from + 1000));
        if (ids.length > 0) await payCommission(owner, seller.user_id, { date: lastDay, accountId: bank });
        paidOut += 1;
      });
    }

    await sql`insert into perf_seed.extras (tenant_id, finished_at) values (${tenantId}, now())`;
    await sql`analyze`;
    const said = [
      `Extras up to ${lastDay}: ${employees.length} employees with a run each month, ${sent} branch transfers, ${cheques} cheques issued, ${writtenOff} bad debts written off, ${refunds} refunds, ${paidOut} salespeople paid commission; daily expenses, money in and out and manual journals each day.`,
      ...[...failures].map(([step, seen]) => `${step}: ${seen.count} failed; the first: ${seen.first}`),
    ];
    for (const line of said) log(line);
    return said;
  } finally {
    await sql.end();
    await closeDb();
  }
}
