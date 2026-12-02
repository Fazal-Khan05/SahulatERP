import "server-only";
import { sql } from "drizzle-orm";
import { withTenant } from "@/db";
import { UserError } from "@/lib/errors";
import { isMonthStart } from "@/modules/numbering/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { checklist, type CheckLine, type PeriodState, type YearClose } from "./rules";

// The month-end checklist and the year-end close (batch G), read for an owner, an accountant or
// the auditor who works in every branch.

export function requirePeriodClose(ctx: TenantContext): void {
  if (!can(ctx.role, "period_close.read")) throw new UserError("Only an owner, an accountant or an auditor can see the period close.");
  if (ctx.branchIds !== null) throw new UserError("The books are closed by someone who works in every branch.");
}

/** What still waits in the month that starts on `month`, line by line. */
export async function getChecklist(ctx: TenantContext, month: string): Promise<CheckLine[]> {
  requirePeriodClose(ctx);
  if (!isMonthStart(month)) throw new UserError("Choose a month.");
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ item: string; part: string; waiting: string }>(sql`select item, part, waiting::text from app.period_close_checklist(${month}::date)`),
  );
  return checklist(rows.map((row) => ({ item: row.item, part: row.part, waiting: Number(row.waiting) })), month);
}

/** Every month of every fiscal year, oldest first, and every close, with the journals' numbers. */
export async function getPeriodsAndCloses(ctx: TenantContext): Promise<{ periods: PeriodState[]; closes: YearClose[] }> {
  requirePeriodClose(ctx);
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const periods = await tx.execute<{ id: string; year_start: string; starts_on: string; ends_on: string; locked: boolean }>(sql`
      select id, year_start::text, starts_on::text, ends_on::text, locked_at is not null as locked
      from public.fiscal_periods where tenant_id = ${ctx.tenantId} order by starts_on`);
    const closes = await tx.execute<{ id: string; year_start: string; number: string; profit: string; status: "posted" | "reversed"; journal_id: string; reverse_reason: string | null }>(sql`
      select id, year_start::text, number, profit::text, status, journal_id, reverse_reason
      from public.year_closes where tenant_id = ${ctx.tenantId} order by year_start, created_at`);
    return {
      periods: periods.map((p) => ({ id: p.id, yearStart: p.year_start, startsOn: p.starts_on, endsOn: p.ends_on, locked: p.locked })),
      closes: closes.map((c) => ({ id: c.id, yearStart: c.year_start, number: c.number, profit: c.profit, status: c.status, journalId: c.journal_id, reverseReason: c.reverse_reason })),
    };
  });
}

/** The lines of a closing journal (or its reversal), for the screen. */
export async function getJournalLines(ctx: TenantContext, journalId: string): Promise<{ account: string; debit: string; credit: string }[]> {
  requirePeriodClose(ctx);
  return withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ account: string; debit: string; credit: string }>(sql`
      select a.code || ' ' || a.name as account, l.debit::text, l.credit::text
      from public.journal_lines l join public.accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
      where l.tenant_id = ${ctx.tenantId} and l.journal_id = ${journalId}::uuid order by l.line_no`),
  );
}
