import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { readCancel, type RawCancel } from "@/modules/cash-bank/rules";
import { sharedRefusal } from "@/modules/customer-refunds/commands";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { openForWriteOff } from "./queries";
import { readWriteOff, type RawWriteOff } from "./rules";

// Writing off a bad debt (batch D). Nothing here writes a row: each command asks the database's
// own function, which writes the write-off, its journals and its audit rows in one act, or
// refuses (drizzle/0050_customer_refunds_write_offs.sql). No commission is released by it.

function refusal(error: unknown, date: string | null): unknown {
  if (error instanceof UserError) return error;
  const code = pgCode(error);
  if (code === "SE150") return new UserError("That is not in this company.");
  if (code === "SE155" || code === "SE102") return new UserError("One of the invoices has less still owed on it than that, or is dated after the write-off. Reload the page and try again.");
  if (code === "SE154") return new UserError("That will not do: enter amounts in rupees and paisa above nothing, and say why.");
  if (code === "SE156") return new UserError("It has already been undone.");
  if (code === "SE157") return new UserError("That date is before the write-off's own date.");
  if (code === "SE158") return new UserError("This form was already sent with other figures, and recorded then. Reload the page to enter another.");
  if (code === "22P02") return new UserError("Choose the customer again: it is not in this company.");
  return sharedRefusal(code, date);
}

export function requireWriter(ctx: TenantContext): void {
  if (!can(ctx.role, "bad_debt.manage")) throw new UserError("Only the owner or an accountant writes off a bad debt.");
  if (ctx.branchIds !== null) throw new UserError("Bad debts are written off by someone who works in every branch.");
}

/** Writes off what is typed against each invoice. Sent twice from the same form, it is recorded once. */
export async function recordWriteOff(ctx: TenantContext, raw: RawWriteOff & { clientKey?: unknown }): Promise<{ id: string; number: string }> {
  requireWriter(ctx);
  const customerId = typeof raw.customerId === "string" ? raw.customerId.trim() : "";
  if (!isUuid(customerId)) throw new UserError("Choose the customer.");
  const open = await openForWriteOff(ctx, customerId);
  const read = readWriteOff(raw, open, todayIso(new Date()));
  if (!read.ok) throw new UserError(read.reason);
  const w = read.writeOff;
  const lines = w.lines.map((l) => (l.kind === "invoice" ? { invoice_id: l.id, amount: l.amount.toFixed(2) } : { opening_balance_id: l.id, amount: l.amount.toFixed(2) }));
  const key = isUuid(raw.clientKey) ? raw.clientKey : randomUUID();
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ number: string }>(sql`
        select app.record_bad_debt_write_off(${key}::uuid, ${w.customerId}::uuid, ${w.date}::date, ${w.reason}, ${JSON.stringify(lines)}::jsonb) as number`);
      return { id: key, number: row.number };
    });
  } catch (error) {
    throw refusal(error, w.date) ?? error;
  }
}

/** Undoes a write-off with a reversal on the day given, with the reason: the invoices are owed again. */
export async function undoWriteOff(ctx: TenantContext, id: unknown, raw: RawCancel): Promise<void> {
  requireWriter(ctx);
  if (!isUuid(id)) throw new UserError("That is not in this company.");
  const read = readCancel(raw, todayIso(new Date()));
  if (!read.ok) throw new UserError(read.reason.replace("it is cancelled", "it is undone"));
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.undo_bad_debt_write_off(${id}::uuid, ${read.date}::date, ${read.reason})`));
  } catch (error) {
    throw refusal(error, read.date) ?? error;
  }
}
