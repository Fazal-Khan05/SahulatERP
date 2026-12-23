import "server-only";
import Decimal from "decimal.js";
import { sql, type SQL } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { UserError } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { selectYearStart } from "@/modules/reports/queries";
import { requireReceiptAccess } from "@/modules/receipts/queries";
import type { ChequeStage, ReceiptMethod } from "@/modules/receipts/rules";
import { selectBaseCurrency } from "@/modules/sales/queries";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { byFiscalYear, customerTable, openedPeriod, paymentsTable, periodTable, readReceivedFilter, type Context, type CustomerSums, type LinkedTable, type PaymentRow, type ReceivedFilter, type Sums } from "./rules";

// Payments received, read from the receipts through the signed-in member's own access: row-level
// security decides which receipts the reader sees, so a member limited to some branches is shown
// those branches' and a role that reads no receipts is refused. The figures are the receipts'
// own; each is what its journal took off what the customer owes, or added to their advance.

const d = (value: string | null | undefined) => new Decimal(value ?? "0");

/** How many rows a screen lists, a printed page, and a file (as many as the general ledger's: a larger workbook takes too long to make). */
export const SCREEN_LIMIT = 500;
export const PRINT_LIMIT = 5000;
export const FILE_LIMIT = 20_000;

/**
 * What was asked for, with the period each view opens with when no dates were given. A branch
 * that is not this company's, or that the member does not work in, is dropped.
 */
export async function loadReceivedFilter(ctx: TenantContext, raw: Record<string, unknown>): Promise<ReceivedFilter> {
  const today = todayIso(new Date());
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [first] = await tx.execute<{ start: string | null }>(sql`select min(year_start)::text as start from public.fiscal_periods where tenant_id = ${ctx.tenantId}`);
    const yearStart = await selectYearStart(tx, ctx.tenantId, today);
    const filter = readReceivedFilter(raw, { today, yearStart, firstYear: first?.start ?? yearStart });
    if (filter.branchId === null) return filter;
    const [branch] = await tx.execute(sql`select 1 from public.branches where tenant_id = ${ctx.tenantId} and id = ${filter.branchId}::uuid`);
    return branch && (ctx.branchIds === null || ctx.branchIds.includes(filter.branchId)) ? filter : { ...filter, branchId: null };
  });
}

/** Whose receipts, for a table with a customer_id: the opened customer, those matching what was typed, or everyone's. */
function whose(ctx: TenantContext, filter: ReceivedFilter, customer: SQL): SQL {
  if (filter.view === "customer" && filter.open !== null) return sql`and ${customer} = ${filter.open}::uuid`;
  if (filter.search === "") return sql``;
  const pattern = `%${filter.search.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`and ${customer} in (select c.id from public.customers c where c.tenant_id = ${ctx.tenantId} and (c.name ilike ${pattern} or c.code ilike ${pattern}))`;
}

/** The posted, bounced and cancelled receipts asked for. */
function asked(ctx: TenantContext, filter: ReceivedFilter): SQL {
  const { from, to } = openedPeriod(filter);
  return sql`r.tenant_id = ${ctx.tenantId} and r.status <> 'draft' and r.receipt_date between ${from}::date and ${to}::date
    ${filter.branchId === null ? sql`` : sql`and r.branch_id = ${filter.branchId}::uuid`}
    ${filter.method === null ? sql`` : sql`and r.method = ${filter.method}`}
    ${whose(ctx, filter, sql`r.customer_id`)}`;
}

const COUNTED = sql`r.status = 'posted' and (r.method <> 'cheque' or r.cheque_status = 'cleared')`;
const WAITING = sql`r.status = 'posted' and r.method = 'cheque' and r.cheque_status <> 'cleared'`;
const SUMS = sql`
  count(*) filter (where ${COUNTED})::int as payments,
  coalesce(sum(r.amount) filter (where ${COUNTED} and r.method = 'cash'), 0)::text as cash,
  coalesce(sum(r.amount) filter (where ${COUNTED} and r.method = 'bank'), 0)::text as bank,
  coalesce(sum(r.amount) filter (where ${COUNTED} and r.method = 'cheque'), 0)::text as cleared,
  count(*) filter (where ${WAITING})::int as waiting_count,
  coalesce(sum(r.amount) filter (where ${WAITING}), 0)::text as waiting,
  count(*) filter (where r.status <> 'posted')::int as taken_back_count,
  coalesce(sum(r.amount) filter (where r.status <> 'posted'), 0)::text as taken_back`;

type SumsRow = { payments: number; cash: string; bank: string; cleared: string; waiting_count: number; waiting: string; taken_back_count: number; taken_back: string };
const sums = (row: SumsRow): Sums => ({ payments: row.payments, cash: d(row.cash), bank: d(row.bank), cleared: d(row.cleared), waitingCount: row.waiting_count, waiting: d(row.waiting) });
const takenBack = (rows: readonly SumsRow[]) => ({ count: rows.reduce((total, row) => total + row.taken_back_count, 0), amount: rows.reduce((total, row) => total.plus(row.taken_back), new Decimal(0)) });

/** What was paid back to customers in the same days, of the same customers, for those who may read refunds. By whichever method: a customer who paid by cheque is paid back in cash or from the bank. */
async function refunds(tx: Tx, ctx: TenantContext, filter: ReceivedFilter): Promise<Pick<Context, "refunded" | "refundsHidden">> {
  if (!can(ctx.role, "customer_refund.read") || ctx.branchIds !== null) return { refunded: null, refundsHidden: "role" };
  if (filter.branchId !== null) return { refunded: null, refundsHidden: "branch" };
  const { from, to } = openedPeriod(filter);
  const [row] = await tx.execute<{ amount: string }>(sql`
    select coalesce(sum(f.amount), 0)::text as amount
    from public.customer_refunds f
    where f.tenant_id = ${ctx.tenantId} and f.status = 'posted' and f.refund_date between ${from}::date and ${to}::date
      ${whose(ctx, filter, sql`f.customer_id`)}`);
  return { refunded: d(row?.amount), refundsHidden: null };
}

/** The report, as a table with where each row leads, for the screen, the printer and the file alike. `limit` is how many payments, or customers, it lists. */
export async function getPaymentsReceived(ctx: TenantContext, filter: ReceivedFilter, limit: number | null = null): Promise<LinkedTable> {
  requireReceiptAccess(ctx);
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const currency = await selectBaseCurrency(tx, ctx.tenantId);
    // The branches the figures are of: the one asked for, or all of a limited member's. Said on every copy, so that a branch's money is never taken for the company's.
    const covered = filter.branchId !== null ? [filter.branchId] : ctx.branchIds;
    const branches = covered === null ? [] : await tx.execute<{ id: string; name: string }>(sql`select id, name from public.branches where tenant_id = ${ctx.tenantId} order by name`);
    const branch = covered === null ? null : branches.filter((row) => covered.includes(row.id)).map((row) => row.name).join(" and ") || "your branches";
    const refunded = await refunds(tx, ctx, filter);
    const context = (rows: readonly SumsRow[]): Context => ({ currency, branch, takenBack: takenBack(rows), ...refunded });

    if (filter.open !== null) return opened(tx, ctx, filter, limit, context);
    if (filter.view === "customer") {
      const rows = await tx.execute<SumsRow & { customer_id: string; code: string | null; name: string; last_paid: string | null }>(sql`
        select x.*, c.code, c.name from (
          select r.customer_id, (max(r.receipt_date) filter (where ${COUNTED}))::text as last_paid, ${SUMS}
          from public.receipts r where ${asked(ctx, filter)} group by r.customer_id) x
        join public.customers c on c.tenant_id = ${ctx.tenantId} and c.id = x.customer_id`);
      return customerTable(rows.map((row): CustomerSums => ({ customerId: row.customer_id, code: row.code, name: row.name, lastPaid: row.last_paid, ...sums(row) })), filter, context(rows), limit);
    }
    // A fiscal year is added up from its months, so the day it begins is worked out in one place.
    const key = filter.view === "day" ? sql`r.receipt_date::text` : sql`to_char(r.receipt_date, 'YYYY-MM')`;
    const rows = await tx.execute<SumsRow & { key: string }>(sql`select ${key} as key, ${SUMS} from public.receipts r where ${asked(ctx, filter)} group by 1`);
    const found = rows.map((row) => ({ key: row.key, ...sums(row) }));
    return periodTable(filter.view === "year" ? byFiscalYear(found, await selectYearStart(tx, ctx.tenantId, filter.to)) : found, filter, context(rows));
  });
}

type PaymentDbRow = { id: string; date: string; number: string; customer: string; method: ReceiptMethod; stage: ChequeStage | null; cheque_number: string | null; cheque_bank: string | null; reference: string | null; amount: string };

/** The payments behind one row. */
async function opened(tx: Tx, ctx: TenantContext, filter: ReceivedFilter, limit: number | null, context: (rows: readonly SumsRow[]) => Context): Promise<LinkedTable> {
  let customer: string | null = null;
  if (filter.view === "customer") {
    const [row] = await tx.execute<{ code: string | null; name: string }>(sql`select code, name from public.customers where tenant_id = ${ctx.tenantId} and id = ${filter.open}::uuid`);
    if (!row) throw new UserError("That customer is not in this company.");
    customer = row.code ? `${row.name} (${row.code})` : row.name;
  }
  const [totals] = await tx.execute<SumsRow>(sql`select ${SUMS} from public.receipts r where ${asked(ctx, filter)}`);
  const rows = await tx.execute<PaymentDbRow>(sql`
    select r.id, r.receipt_date::text as date, r.number, c.name as customer, r.method, r.cheque_status as stage, r.cheque_number, r.cheque_bank, r.reference, r.amount::text
    from public.receipts r
    join public.customers c on c.tenant_id = r.tenant_id and c.id = r.customer_id
    where ${asked(ctx, filter)} and r.status = 'posted'
    order by r.receipt_date desc, r.number desc
    ${limit === null ? sql`` : sql`limit ${limit}`}`);
  const list = rows.map((row): PaymentRow => ({ id: row.id, date: row.date, number: row.number, customer: row.customer, method: row.method, stage: row.stage, chequeNumber: row.cheque_number, chequeBank: row.cheque_bank, reference: row.reference, amount: d(row.amount) }));
  return paymentsTable(list, sums(totals), filter, customer, context([totals]));
}
