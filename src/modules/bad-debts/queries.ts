import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError } from "@/lib/errors";
import { journalLines, type JournalLine } from "@/modules/customer-refunds/queries";
import { can, type TenantContext } from "@/modules/tenant/rules";
import type { WriteOffTarget } from "./rules";

// Bad debts written off (batch D): the list, one write-off with its invoices and journals, and
// what a customer still owes that may be written off. Read under row-level security: the owner,
// an accountant and the auditor who work in every branch.

const exact = (value: string | null) => new Decimal(value ?? "0");

export function requireWriteOffReader(ctx: TenantContext): void {
  if (!can(ctx, "bad_debt.read")) throw new UserError("Your role does not include bad debts.");
  if (ctx.branchIds !== null) throw new UserError("Bad debts are kept by someone who works in every branch.");
}

/** What a customer still owes, invoice by invoice, as app.receivables_open gives it. */
export async function openForWriteOff(ctx: TenantContext, customerId: string): Promise<(WriteOffTarget & { date: string; dueDate: string; total: Decimal })[]> {
  requireWriteOffReader(ctx);
  if (!isUuid(customerId)) return [];
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ kind: "invoice" | "opening"; id: string; number: string | null; document_date: string; due_date: string; total: string; outstanding: string }>(sql`
      select kind, id, number, document_date::text, due_date::text, total::text, outstanding::text from app.receivables_open(${customerId}::uuid)`),
  );
  return rows.map((r) => ({ kind: r.kind, id: r.id, number: r.number, date: r.document_date, dueDate: r.due_date, total: exact(r.total), outstanding: exact(r.outstanding) }));
}

export type WriteOffRow = { id: string; number: string; date: string; customerId: string; customer: string; amount: Decimal; reason: string; status: "posted" | "cancelled" };
type RawRow = { id: string; number: string; date: string; customer_id: string; customer: string; amount: string; reason: string; status: "posted" | "cancelled" };
const toRow = (r: RawRow): WriteOffRow => ({ id: r.id, number: r.number, date: r.date, customerId: r.customer_id, customer: r.customer, amount: exact(r.amount), reason: r.reason, status: r.status });

export async function listWriteOffs(ctx: TenantContext, customerId: string | null = null): Promise<WriteOffRow[]> {
  requireWriteOffReader(ctx);
  if (customerId !== null && !isUuid(customerId)) return [];
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<RawRow>(sql`
      select w.id, w.number, w.write_off_date::text as date, w.customer_id, c.name as customer, w.amount::text, w.reason, w.status
      from public.bad_debt_write_offs w join public.customers c on c.tenant_id = w.tenant_id and c.id = w.customer_id
      where w.tenant_id = ${ctx.tenantId} and (${customerId}::uuid is null or w.customer_id = ${customerId}::uuid)
      order by w.write_off_date desc, w.number desc limit 200`),
  );
  return rows.map(toRow);
}

export type WriteOffDetail = WriteOffRow & {
  cancelReason: string | null;
  cancelDate: string | null;
  lines: { number: string; amount: Decimal; taxPart: Decimal }[];
  journal: JournalLine[];
  reversal: JournalLine[];
};

export async function getWriteOff(ctx: TenantContext, id: string): Promise<WriteOffDetail | null> {
  requireWriteOffReader(ctx);
  if (!isUuid(id)) return null;
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [row] = await tx.execute<RawRow & { cancel_reason: string | null; cancel_date: string | null; journal_id: string; reversal_journal_id: string | null }>(sql`
      select w.id, w.number, w.write_off_date::text as date, w.customer_id, c.name as customer, w.amount::text, w.reason, w.status, w.cancel_reason, w.cancel_date::text,
        w.journal_id, w.reversal_journal_id
      from public.bad_debt_write_offs w join public.customers c on c.tenant_id = w.tenant_id and c.id = w.customer_id
      where w.tenant_id = ${ctx.tenantId} and w.id = ${id}`);
    if (!row) return null;
    const lines = await tx.execute<{ number: string | null; on_invoice: boolean; amount: string; tax_part: string }>(sql`
      select coalesce(d.number, b.document_number) as number, l.invoice_id is not null as on_invoice, l.amount::text, l.tax_part::text
      from public.bad_debt_write_off_lines l
      left join public.sales_documents d on d.tenant_id = l.tenant_id and d.id = l.invoice_id
      left join public.opening_balances b on b.tenant_id = l.tenant_id and b.id = l.opening_balance_id
      where l.tenant_id = ${ctx.tenantId} and l.write_off_id = ${id} order by l.line_no`);
    return {
      ...toRow(row),
      cancelReason: row.cancel_reason,
      cancelDate: row.cancel_date,
      // An invoice has no number for someone who may not see sales.
      lines: lines.map((l) => ({ number: l.number ?? (l.on_invoice ? "An invoice" : "Opening balance"), amount: exact(l.amount), taxPart: exact(l.tax_part) })),
      journal: await journalLines(tx, ctx, [row.journal_id]),
      reversal: await journalLines(tx, ctx, [row.reversal_journal_id]),
    };
  });
}
