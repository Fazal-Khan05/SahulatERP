import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { isUuid, withTenant, type Tx } from "@/db";
import { UserError } from "@/lib/errors";
import { can, type TenantContext } from "@/modules/tenant/rules";
import type { RefundSource, RefundStatus } from "./rules";

// Reading money back from suppliers (Batch C): for the owner and whoever keeps or checks the
// books, in the branches they work in. Row-level security decides what each member sees.

export function requireRefundAccess(ctx: TenantContext): void {
  if (!can(ctx.role, "supplier_payment.read")) throw new UserError("Your role does not include supplier payments.");
}

const d = (value: string | null | undefined) => new Decimal(value ?? "0");

/**
 * What a supplier holds of the company's in a branch: what is left of each posted payment (made
 * ahead, or not all set against bills) and of each posted return's credit, oldest first.
 */
export async function selectRefundSources(tx: Tx, tenantId: string, supplierId: string, branchId: string): Promise<RefundSource[]> {
  if (!isUuid(supplierId) || !isUuid(branchId)) return [];
  const rows = await tx.execute<{ kind: "payment" | "return"; id: string; number: string; date: string; left: string }>(sql`
    select * from (
      select 'payment'::text as kind, p.id, p.number, p.payment_date::text as date,
        (p.amount
          - coalesce((select sum(a.amount) from supplier_payment_allocations a where a.tenant_id = p.tenant_id and a.payment_id = p.id), 0)
          - coalesce((select sum(s.amount) from supplier_opening_settlements s where s.tenant_id = p.tenant_id and s.payment_id = p.id), 0)
          - coalesce((select sum(r.amount) from supplier_refund_sources r join supplier_refunds f on f.tenant_id = r.tenant_id and f.id = r.refund_id
                      where r.tenant_id = p.tenant_id and r.payment_id = p.id and f.status = 'posted'), 0))::text as left
      from supplier_payments p
      where p.tenant_id = ${tenantId}::uuid and p.supplier_id = ${supplierId}::uuid and p.branch_id = ${branchId}::uuid and p.status = 'posted'
      union all
      select 'return', r.id, r.number, r.return_date::text,
        (r.credit
          - coalesce((select sum(a.amount) from supplier_return_allocations a where a.tenant_id = r.tenant_id and a.return_id = r.id), 0)
          - coalesce((select sum(x.amount) from supplier_refund_sources x join supplier_refunds f on f.tenant_id = x.tenant_id and f.id = x.refund_id
                      where x.tenant_id = r.tenant_id and x.return_id = r.id and f.status = 'posted'), 0))::text
      from supplier_returns r
      where r.tenant_id = ${tenantId}::uuid and r.supplier_id = ${supplierId}::uuid and r.branch_id = ${branchId}::uuid and r.status = 'posted'
    ) held
    where held.left::numeric > 0
    order by held.date, held.number`);
  return rows.map((row) => ({ kind: row.kind, id: row.id, number: row.number, date: row.date, left: d(row.left) }));
}

/** What a supplier holds of the company's in a branch: for the page that records money back. */
export async function listRefundSources(ctx: TenantContext, supplierId: string, branchId: string): Promise<RefundSource[]> {
  requireRefundAccess(ctx);
  return withTenant(ctx.userId, ctx.tenantId, (tx) => selectRefundSources(tx, ctx.tenantId, supplierId, branchId));
}

export type RefundRow = { id: string; status: RefundStatus; number: string; date: string; supplierName: string; accountName: string; amount: Decimal };
export const REFUND_LIST_LIMIT = 200;

/** The newest money back from suppliers. */
export async function listRefunds(ctx: TenantContext): Promise<{ rows: RefundRow[]; more: boolean }> {
  requireRefundAccess(ctx);
  const found = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ id: string; status: RefundStatus; number: string; refund_date: string; supplier_name: string; account_name: string; amount: string }>(sql`
      select f.id, f.status, f.number, f.refund_date::text, s.name as supplier_name, a.code || ' ' || a.name as account_name, f.amount::text
      from supplier_refunds f
      join suppliers s on s.tenant_id = f.tenant_id and s.id = f.supplier_id
      join accounts a on a.tenant_id = f.tenant_id and a.id = f.account_id
      where f.tenant_id = ${ctx.tenantId}::uuid
      order by f.refund_date desc, f.number desc
      limit ${REFUND_LIST_LIMIT + 1}`),
  );
  return {
    more: found.length > REFUND_LIST_LIMIT,
    rows: found.slice(0, REFUND_LIST_LIMIT).map((row) => ({ id: row.id, status: row.status, number: row.number, date: row.refund_date, supplierName: row.supplier_name, accountName: row.account_name, amount: d(row.amount) })),
  };
}

export type Refund = RefundRow & {
  supplierId: string;
  branchName: string;
  reference: string | null;
  note: string | null;
  journalId: string;
  reversalJournalId: string | null;
  cancelledOn: string | null;
  cancelReason: string | null;
  sources: { kind: "payment" | "return"; id: string; number: string; amount: Decimal }[];
};

/** One money back, with what it took back from. Null when it is not one this member may read. */
export async function getRefund(ctx: TenantContext, id: string): Promise<Refund | null> {
  requireRefundAccess(ctx);
  if (!isUuid(id)) return null;
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [row] = await tx.execute<{
      id: string; status: RefundStatus; number: string; refund_date: string; supplier_id: string; supplier_name: string; branch_name: string; account_name: string; amount: string;
      reference: string | null; note: string | null; journal_id: string; reversal_journal_id: string | null; cancelled_on: string | null; cancel_reason: string | null;
    }>(sql`
      select f.id, f.status, f.number, f.refund_date::text, f.supplier_id, s.name as supplier_name, b.name as branch_name, a.code || ' ' || a.name as account_name, f.amount::text,
             f.reference, f.note, f.journal_id, f.reversal_journal_id, f.cancelled_on::text, f.cancel_reason
      from supplier_refunds f
      join suppliers s on s.tenant_id = f.tenant_id and s.id = f.supplier_id
      join branches b on b.tenant_id = f.tenant_id and b.id = f.branch_id
      join accounts a on a.tenant_id = f.tenant_id and a.id = f.account_id
      where f.tenant_id = ${ctx.tenantId}::uuid and f.id = ${id}::uuid`);
    if (!row) return null;
    const sources = await tx.execute<{ kind: "payment" | "return"; id: string; number: string; amount: string }>(sql`
      select case when x.payment_id is not null then 'payment' else 'return' end as kind, coalesce(x.payment_id, x.return_id) as id, coalesce(p.number, r.number) as number, x.amount::text
      from supplier_refund_sources x
      left join supplier_payments p on p.tenant_id = x.tenant_id and p.id = x.payment_id
      left join supplier_returns r on r.tenant_id = x.tenant_id and r.id = x.return_id
      where x.tenant_id = ${ctx.tenantId}::uuid and x.refund_id = ${id}::uuid
      order by coalesce(p.payment_date, r.return_date), 3`);
    return {
      id: row.id, status: row.status, number: row.number, date: row.refund_date, supplierId: row.supplier_id, supplierName: row.supplier_name, branchName: row.branch_name, accountName: row.account_name,
      amount: d(row.amount), reference: row.reference, note: row.note, journalId: row.journal_id, reversalJournalId: row.reversal_journal_id, cancelledOn: row.cancelled_on, cancelReason: row.cancel_reason,
      sources: sources.map((s) => ({ kind: s.kind, id: s.id, number: s.number, amount: d(s.amount) })),
    };
  });
}
