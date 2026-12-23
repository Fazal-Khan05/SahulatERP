import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { isUuid, withTenant, type Tx } from "@/db";
import { UserError } from "@/lib/errors";
import { can, type TenantContext } from "@/modules/tenant/rules";
import type { CreditSource } from "./rules";

// Money paid back to customers (batch D): the list, one refund with its journal and whose credit
// it used, and a customer's credit that may be paid back. Read under row-level security, and
// through app.customer_refundable: the owner, an accountant and the auditor who work in every branch.

const exact = (value: string | null) => new Decimal(value ?? "0");

export function requireRefundReader(ctx: TenantContext): void {
  if (!can(ctx, "customer_refund.read")) throw new UserError("Your role does not include refunds to customers.");
  if (ctx.branchIds !== null) throw new UserError("Refunds to customers are kept by someone who works in every branch.");
}

export type JournalLine = { account: string; debit: Decimal; credit: Decimal; description: string | null };

/** The lines of the journals named, in order: one document's books. */
export async function journalLines(tx: Tx, ctx: TenantContext, journalIds: readonly (string | null)[]): Promise<JournalLine[]> {
  // A journal is shown whole or not at all: without Accounts and reports the database gives only some of its lines.
  if (!can(ctx, "journal.read")) return [];
  const ids = journalIds.filter((id): id is string => id !== null);
  if (ids.length === 0) return [];
  const rows = await tx.execute<{ account: string; debit: string; credit: string; description: string | null }>(sql`
    select a.code || ' ' || a.name as account, l.debit::text, l.credit::text, l.description
    from public.journal_lines l join public.accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
    join public.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id
    where l.tenant_id = ${ctx.tenantId} and l.journal_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    order by j.created_at, j.id, l.line_no`);
  return rows.map((r) => ({ account: r.account, debit: exact(r.debit), credit: exact(r.credit), description: r.description }));
}

export type RefundRow = { id: string; number: string; date: string; customerId: string; customer: string; account: string; amount: Decimal; status: "posted" | "cancelled" };

type RawRow = { id: string; number: string; date: string; customer_id: string; customer: string; account: string; amount: string; status: "posted" | "cancelled" };
const toRow = (r: RawRow): RefundRow => ({ id: r.id, number: r.number, date: r.date, customerId: r.customer_id, customer: r.customer, account: r.account, amount: exact(r.amount), status: r.status });

/** The newest refunds, of every customer or of one. */
export async function listRefunds(ctx: TenantContext, customerId: string | null = null): Promise<RefundRow[]> {
  requireRefundReader(ctx);
  if (customerId !== null && !isUuid(customerId)) return [];
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<RawRow>(sql`
      select f.id, f.number, f.refund_date::text as date, f.customer_id, c.name as customer, a.name as account, f.amount::text, f.status
      from public.customer_refunds f
      join public.customers c on c.tenant_id = f.tenant_id and c.id = f.customer_id
      join public.accounts a on a.tenant_id = f.tenant_id and a.id = f.account_id
      where f.tenant_id = ${ctx.tenantId} and (${customerId}::uuid is null or f.customer_id = ${customerId}::uuid)
      order by f.refund_date desc, f.number desc limit 200`),
  );
  return rows.map(toRow);
}

export type RefundDetail = RefundRow & { reference: string | null; memo: string | null; cancelReason: string | null; used: { what: string; amount: Decimal }[]; journal: JournalLine[]; reversal: JournalLine[] };

export async function getRefund(ctx: TenantContext, id: string): Promise<RefundDetail | null> {
  requireRefundReader(ctx);
  if (!isUuid(id)) return null;
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [row] = await tx.execute<RawRow & { reference: string | null; memo: string | null; cancel_reason: string | null; journal_id: string; reversal_journal_id: string | null }>(sql`
      select f.id, f.number, f.refund_date::text as date, f.customer_id, c.name as customer, a.name as account, f.amount::text, f.status,
        f.reference, f.memo, f.cancel_reason, f.journal_id, f.reversal_journal_id
      from public.customer_refunds f
      join public.customers c on c.tenant_id = f.tenant_id and c.id = f.customer_id
      join public.accounts a on a.tenant_id = f.tenant_id and a.id = f.account_id
      where f.tenant_id = ${ctx.tenantId} and f.id = ${id}`);
    if (!row) return null;
    const used = await tx.execute<{ what: string; amount: string }>(sql`
      select case when s.receipt_id is not null then 'Advance on receipt ' || coalesce(r.number, '') else 'Credit note ' || coalesce(n.number, '') end as what, s.amount::text
      from public.customer_refund_sources s
      left join public.receipts r on r.tenant_id = s.tenant_id and r.id = s.receipt_id
      left join public.sales_documents n on n.tenant_id = s.tenant_id and n.id = s.credit_note_id
      where s.tenant_id = ${ctx.tenantId} and s.refund_id = ${id} order by s.created_at, s.id`);
    return {
      ...toRow(row),
      reference: row.reference,
      memo: row.memo,
      cancelReason: row.cancel_reason,
      used: used.map((u) => ({ what: u.what.trim(), amount: exact(u.amount) })),
      journal: await journalLines(tx, ctx, [row.journal_id]),
      reversal: await journalLines(tx, ctx, [row.reversal_journal_id]),
    };
  });
}

/** A customer's credit that may be paid back today, oldest first. */
export async function getRefundable(ctx: TenantContext, customerId: string): Promise<CreditSource[]> {
  requireRefundReader(ctx);
  if (!isUuid(customerId)) return [];
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ kind: "receipt" | "credit_note"; id: string; number: string; source_date: string; credit_left: string }>(sql`
      select kind, id, number, source_date::text, credit_left::text from app.customer_refundable(${customerId}::uuid)`),
  );
  return rows.map((r) => ({ kind: r.kind, id: r.id, number: r.number, date: r.source_date, left: exact(r.credit_left) }));
}

export type Choice = { id: string; label: string };

/** The company's customers in use, by name, for the forms' customer list. */
export async function customerChoices(ctx: TenantContext): Promise<Choice[]> {
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ id: string; code: string | null; name: string }>(sql`
      select c.id, c.code, c.name from public.customers c
      where c.tenant_id = ${ctx.tenantId} and c.archived_at is null order by c.name limit 2000`),
  );
  return rows.map((r) => ({ id: r.id, label: r.code ? `${r.name} (${r.code})` : r.name }));
}

/** The cash and bank accounts in use money may be paid out of. */
export async function moneyAccountChoices(ctx: TenantContext): Promise<Choice[]> {
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute<{ id: string; code: string; name: string }>(sql`select id, code, name from app.receipt_accounts()`));
  return rows.map((r) => ({ id: r.id, label: `${r.code} ${r.name}` }));
}
