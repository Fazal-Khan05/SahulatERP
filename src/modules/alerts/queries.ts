import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import type { ModuleState, TenantContext } from "@/modules/tenant/rules";
import { ALERT_KEYS, alertKeysFor, BILL_DAYS, BROKEN_PROMISE_DAYS, DRAFT_DAYS, lineFor, type AlertCounts, type AlertKey, type AlertLine } from "./rules";

// What Home's "Approvals and alerts" counts. Read-only: nothing is stored. Each line is one query,
// and all of them run in one transaction on one connection, so the page costs one trip to the
// database per line at most, sent together.
//
// Who may see what is the database's own rule, as everywhere else: the row-level policies and the
// functions that ask who is reading limit a member to the branches they work in. A line is run
// only for a role that already reads that thing (alertKeysFor); the queries never widen it.

const d = (value: string | null | undefined) => new Decimal(value ?? "0");

type Run<K extends AlertKey> = (tx: Tx, ctx: TenantContext, today: string) => Promise<AlertCounts[K]>;

const RUN: { [K in AlertKey]: Run<K> } = {
  // An item whose stock, in the warehouses this member sees, is at or below its reorder level (an
  // item with none in them counts). An archived item or one with no reorder level never does.
  async reorder(tx, ctx) {
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n
      from public.items i
      cross join lateral (
        select coalesce(sum(b.quantity), 0) as quantity
        from public.stock_balances b
        join public.warehouses w on w.tenant_id = b.tenant_id and w.id = b.warehouse_id
        where b.tenant_id = i.tenant_id and b.item_id = i.id) s
      where i.tenant_id = ${ctx.tenantId}::uuid and i.archived_at is null and i.reorder_level is not null and s.quantity <= i.reorder_level`);
    return { count: row?.n ?? 0 };
  },

  // Customers with an invoice (or opening balance) past its due date. The function answers only
  // those who read what customers owe, and shows a branch-limited member their branches' invoices.
  async overdue(tx, _ctx, today) {
    const [row] = await tx.execute<{ n: number; amount: string }>(sql`
      select count(distinct customer_id)::int as n, coalesce(sum(outstanding), 0)::text as amount
      from app.receivables_open_all()
      where due_date < ${today}::date`);
    return { count: row?.n ?? 0, amount: d(row?.amount) };
  },

  // Posted customer cheques still in hand whose date has come.
  async cheques(tx, ctx, today) {
    const [row] = await tx.execute<{ n: number; amount: string }>(sql`
      select count(*)::int as n, coalesce(sum(amount), 0)::text as amount
      from public.receipts
      where tenant_id = ${ctx.tenantId}::uuid and method = 'cheque' and status = 'posted' and cheque_status = 'received' and cheque_date <= ${today}::date`);
    return { count: row?.n ?? 0, amount: d(row?.amount) };
  },

  // Promises to pay that fall today, or were broken in the last BROKEN_PROMISE_DAYS days, and have
  // not been met (what the customer paid since the promise was made, as the recovery screens read
  // it). Promises are not kept by branch, so a member limited to some branches is shown those of
  // customers who still owe something in their branches.
  async promises(tx, ctx, today) {
    const scoped = ctx.branchIds !== null ? sql`and p.customer_id in (select customer_id from app.receivables_open_all())` : sql``;
    const [row] = await tx.execute<{ due_today: number; broken: number }>(sql`
      select count(*) filter (where p.promised_on = ${today}::date)::int as due_today,
             count(*) filter (where p.promised_on < ${today}::date)::int as broken
      from public.payment_promises p
      where p.tenant_id = ${ctx.tenantId}::uuid
        and p.promised_on between ${today}::date - ${BROKEN_PROMISE_DAYS}::int and ${today}::date
        and app.customer_received(p.customer_id, p.made_on, p.promised_on) < p.amount
        ${scoped}`);
    return { dueToday: row?.due_today ?? 0, broken: row?.broken ?? 0 };
  },

  // Posted supplier bills with something still owed, due within BILL_DAYS days or already late. A
  // bill with no due date is not counted: nothing says when it falls due.
  async bills(tx, ctx, today) {
    const [row] = await tx.execute<{ overdue: number; soon: number; amount: string }>(sql`
      select count(*) filter (where x.due_date < ${today}::date)::int as overdue,
             count(*) filter (where x.due_date >= ${today}::date)::int as soon,
             coalesce(sum(x.owed), 0)::text as amount
      from (
        select b.due_date, b.payable - paid.amount - back.amount as owed
        from public.supplier_bills b
        cross join lateral (
          select coalesce(sum(a.amount), 0) as amount from public.supplier_payment_allocations a
          join public.supplier_payments p on p.tenant_id = a.tenant_id and p.id = a.payment_id
          where a.tenant_id = b.tenant_id and a.bill_id = b.id and p.status = 'posted') paid
        cross join lateral (
          select coalesce(sum(r.amount), 0) as amount from public.supplier_return_allocations r
          where r.tenant_id = b.tenant_id and r.bill_id = b.id) back
        where b.tenant_id = ${ctx.tenantId}::uuid and b.status = 'posted' and b.due_date is not null
          and b.due_date <= ${today}::date + ${BILL_DAYS}::int and b.payable > paid.amount + back.amount) x`);
    return { overdue: row?.overdue ?? 0, soon: row?.soon ?? 0, amount: d(row?.amount) };
  },

  async orders(tx, ctx) {
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from public.sales_documents
      where tenant_id = ${ctx.tenantId}::uuid and kind = 'order' and status = 'on_hold'`);
    return { count: row?.n ?? 0 };
  },

  async "draft-invoices"(tx, ctx) {
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from public.sales_documents
      where tenant_id = ${ctx.tenantId}::uuid and kind = 'invoice' and status = 'draft' and created_at < now() - make_interval(days => ${DRAFT_DAYS}::int)`);
    return { count: row?.n ?? 0 };
  },

  async "draft-bills"(tx, ctx) {
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from public.supplier_bills
      where tenant_id = ${ctx.tenantId}::uuid and status = 'draft' and created_at < now() - make_interval(days => ${DRAFT_DAYS}::int)`);
    return { count: row?.n ?? 0 };
  },

  async "draft-counts"(tx, ctx) {
    const [row] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from public.stock_counts
      where tenant_id = ${ctx.tenantId}::uuid and status = 'draft' and created_at < now() - make_interval(days => ${DRAFT_DAYS}::int)`);
    return { count: row?.n ?? 0 };
  },
};

/**
 * Everything on Home's "Approvals and alerts" for this member, in the order of ALERT_KEYS, each with
 * a count and a link. Lines with nothing to show are left out; a role that reads none of them
 * gets an empty list without the database being asked.
 */
export async function getAlertLines(ctx: TenantContext, modules: ModuleState, today: string): Promise<AlertLine[]> {
  const keys = alertKeysFor(ctx.role, modules);
  if (keys.length === 0) return [];
  const found = await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const run = <K extends AlertKey>(key: K) => (RUN[key] as Run<K>)(tx, ctx, today).then((counts) => [key, counts] as const);
    return Promise.all(keys.map((key) => run(key)));
  });
  const byKey = new Map<AlertKey, AlertCounts[AlertKey]>(found);
  return ALERT_KEYS.flatMap((key) => {
    const counts = byKey.get(key);
    const line = counts === undefined ? null : lineFor(key, counts as never);
    return line ? [line] : [];
  });
}
