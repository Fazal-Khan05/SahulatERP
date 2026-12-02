import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { readCancel, type RawCancel } from "@/modules/cash-bank/rules";
import { periodRefusal } from "@/modules/numbering/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { readRefund, type RawRefund } from "./rules";

// Money paid back to a customer (batch D). Nothing here writes a row: each command asks the
// database's own function, which writes the refund, its journal and its audit rows in one act,
// or refuses (drizzle/0050_customer_refunds_write_offs.sql).

/** What the database's refusals mean, in words. */
export function refusal(error: unknown, date: string | null): unknown {
  if (error instanceof UserError) return error;
  const code = pgCode(error);
  if (code === "SE150") return new UserError("That is not in this company.");
  if (code === "SE151") return new UserError("That is more than the customer's credit on that day. The form shows what may be paid back.");
  if (code === "SE152") return new UserError("Part of that credit has been paid back to the customer, so less is left to set against invoices.");
  if (code === "SE153") return new UserError("Money from this receipt was paid back to the customer. Cancel that refund first.");
  if (code === "SE154") return new UserError("That will not do: enter an amount in rupees and paisa above nothing, and say why when cancelling.");
  if (code === "SE156") return new UserError("It has already been cancelled.");
  if (code === "SE157") return new UserError("That date is before the refund's own date.");
  if (code === "SE158") return new UserError("This form was already sent with other figures, and recorded then. Reload the page to enter another.");
  if (code === "22P02") return new UserError("Choose the customer and the account again: one of them is not in this company.");
  return sharedRefusal(code, date);
}

/** Refusals from the parts this shares with cash and bank and with every posting. */
export function sharedRefusal(code: string | undefined, date: string | null): UserError | null {
  const closed = date ? periodRefusal(code, date) : null;
  if (closed) return new UserError(closed);
  if (code === "SE331") return new UserError("Choose one of the company's cash or bank accounts that is in use.");
  if (code === "SE332") return new UserError("That will not do: check the amount and the reason.");
  if (code === "SE333") return new UserError("That date has not come yet.");
  if (code === "SE341") return new UserError("The account it would post to is archived. Restore the account first, under Settings, Chart of accounts.");
  if (code === "SE064") return new UserError("The chart of accounts has no Bad debts account. Ask for help.");
  if (code === "42501") return new UserError("Your role cannot do that.");
  return null;
}

export function requireRefunder(ctx: TenantContext): void {
  if (!can(ctx.role, "customer_refund.manage")) throw new UserError("Only the owner or an accountant pays money back to a customer.");
  if (ctx.branchIds !== null) throw new UserError("Refunds are recorded by someone who works in every branch.");
}

/** Pays part or all of a customer's credit back. Sent twice from the same form, it is recorded once. */
export async function recordCustomerRefund(ctx: TenantContext, raw: RawRefund & { clientKey?: unknown }): Promise<{ id: string; number: string }> {
  requireRefunder(ctx);
  const read = readRefund(raw, todayIso(new Date()));
  if (!read.ok) throw new UserError(read.reason);
  const r = read.refund;
  if (!isUuid(r.customerId) || !isUuid(r.accountId)) throw new UserError("Choose the customer and the account again: one of them is not in this company.");
  const key = isUuid(raw.clientKey) ? raw.clientKey : randomUUID();
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ number: string }>(sql`
        select app.record_customer_refund(${key}::uuid, ${r.customerId}::uuid, ${r.date}::date, ${r.accountId}::uuid, ${r.amount.toFixed(2)}::numeric, ${r.reference}, ${r.memo}) as number`);
      return { id: key, number: row.number };
    });
  } catch (error) {
    throw refusal(error, r.date) ?? error;
  }
}

/** Takes back a refund made by mistake with a reversal on the day given, with the reason. */
export async function cancelCustomerRefund(ctx: TenantContext, id: unknown, raw: RawCancel): Promise<void> {
  requireRefunder(ctx);
  if (!isUuid(id)) throw new UserError("That is not in this company.");
  const read = readCancel(raw, todayIso(new Date()));
  if (!read.ok) throw new UserError(read.reason);
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.cancel_customer_refund(${id}::uuid, ${read.date}::date, ${read.reason})`));
  } catch (error) {
    throw refusal(error, read.date) ?? error;
  }
}
