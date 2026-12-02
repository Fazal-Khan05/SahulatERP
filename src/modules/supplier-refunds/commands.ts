import "server-only";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { isIsoDate } from "@/modules/currencies/rules";
import { periodRefusal } from "@/modules/numbering/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { selectRefundSources } from "./queries";
import { readRefund, takeBack, type RawRefund } from "./rules";

// The commands behind money back from a supplier (Batch C). Each only asks the database's own
// function, which takes the number, posts the journal and writes the audit rows in the same
// transaction, or refuses. The checks here give plain words first; the database checks again.

const ONLY_BOOKS = "Only an owner or an accountant can record money back from a supplier.";
const GONE = "That money back is not in this company.";

/** What to tell someone whose money back the database refused, or null for anything unexpected. */
export function refundRefusal(error: unknown, date: string): UserError | null {
  const code = pgCode(error);
  const closed = periodRefusal(code, date);
  if (closed) return new UserError(closed);
  if (code === "SE015") return new UserError("That date is before the day the books were opened.");
  if (code === "SE064") return new UserError("The chart of accounts lacks an account money back posts to. Set the company up first.");
  if (code === "SE241") return new UserError("The money comes into a cash or bank account that is in use. Choose another account.");
  if (code === "SE272" || code === "SE242") return new UserError("That date has not come yet, or is before what it follows: money back is cancelled on or after its own day.");
  if (code === "SE277" || code === "SE278") return new UserError("More is taken back than is left of a payment or a return: it may have been set against a bill or given back since you opened this page. Reload it.");
  if (code === "SE279") return new UserError("Something on the form is not a payment or a return of this supplier in this branch, dated on or before the day. Reload the page.");
  if (code === "SE280") return new UserError("That money back is already cancelled, or is not in this company. Reload the page.");
  if (code === "40P01") return new UserError("Someone else was working on the same supplier at that moment. Nothing was changed; try again.");
  if (code === "42501") return new UserError("Your role cannot do that.");
  if (code === "SE219" || code === "23514" || code === "23503") return new UserError("This money back could not be saved as it stands. Reload the page and try again.");
  return null;
}

/** Records money back from a supplier: what came back of which payments made ahead and goods sent back, into which account. */
export async function recordRefund(ctx: TenantContext, raw: RawRefund): Promise<{ id: string; number: string }> {
  if (!can(ctx.role, "supplier_payment.manage")) throw new UserError(ONLY_BOOKS);
  const read = readRefund(raw);
  if (!read.ok) throw new UserError(read.reason);
  const refund = read.refund;
  if (refund.date > todayIso(new Date())) throw new UserError("Money back cannot be dated on a day that has not come yet.");
  if (!isUuid(refund.supplierId)) throw new UserError("Choose the supplier from the list.");
  if (!isUuid(refund.branchId)) throw new UserError("Choose the branch from your own branches.");
  if (!isUuid(refund.accountId)) throw new UserError("Choose the cash or bank account from the list.");
  for (const line of refund.lines) if (!isUuid(line.id)) throw new UserError("A payment or return on the form has nothing left to give back. Reload the page.");
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const worked = takeBack(refund.date, refund.lines, await selectRefundSources(tx, ctx.tenantId, refund.supplierId, refund.branchId));
      if (!worked.ok) throw new UserError(worked.reason);
      const list = JSON.stringify(refund.lines.map((line) => ({ [line.kind === "payment" ? "payment_id" : "return_id"]: line.id, amount: line.amount.toFixed(2) })));
      const [row] = await tx.execute<{ number: string }>(sql`
        select app.record_supplier_refund(${refund.key}::uuid, ${refund.date}::date, ${refund.supplierId}::uuid, ${refund.branchId}::uuid, ${refund.accountId}::uuid,
          ${refund.reference}, ${refund.note}, ${list}::jsonb) as number`);
      return { id: refund.key, number: row.number };
    });
  } catch (error) {
    throw refundRefusal(error, refund.date) ?? error;
  }
}

/** Cancels money back recorded by mistake: its journal is reversed on the day given, and what it took back is left again. */
export async function cancelRefund(ctx: TenantContext, id: unknown, raw: { date?: unknown; reason?: unknown }): Promise<void> {
  if (!can(ctx.role, "supplier_payment.manage")) throw new UserError(ONLY_BOOKS);
  if (!isUuid(id)) throw new UserError(GONE);
  if (!isIsoDate(raw.date)) throw new UserError("Enter the day it is cancelled.");
  const date = raw.date;
  if (date > todayIso(new Date())) throw new UserError("That date has not come yet.");
  const why = typeof raw.reason === "string" ? raw.reason.trim().replace(/\s+/g, " ") : "";
  if (why.length < 3) throw new UserError("Say why it is cancelled, in a few words.");
  if (why.length > 300) throw new UserError("The reason: use at most 300 characters.");
  try {
    await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ status: string; refund_date: string }>(sql`select status, refund_date::text from supplier_refunds where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
      if (!row) throw new UserError(GONE);
      if (row.status !== "posted") throw new UserError("This money back is already cancelled.");
      if (date < row.refund_date) throw new UserError(`It is dated ${row.refund_date.split("-").reverse().join("-")}. It cannot be cancelled before that day.`);
      await tx.execute(sql`select app.cancel_supplier_refund(${id}::uuid, ${date}::date, ${why})`);
    });
  } catch (error) {
    throw refundRefusal(error, date) ?? error;
  }
}
