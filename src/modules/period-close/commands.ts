import "server-only";
import { sql } from "drizzle-orm";
import { withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { isMonthStart } from "@/modules/numbering/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { readReason } from "./rules";

// The year-end close (batch G). Nothing here writes a row: each command asks the database's own
// function, which posts the closing journal (or its reversal) with its audit rows in one act, or
// refuses (drizzle/0053_period_close_fixed_assets.sql).

const WHOLE_COMPANY = "The books are closed by someone who works in every branch.";

function refusal(error: unknown): unknown {
  if (error instanceof UserError) return error;
  switch (pgCode(error)) {
    case "SE402":
      return new UserError("That fiscal year is not open in this company.");
    case "SE403":
      return new UserError("Lock every month of the year first. An owner locks each month here, once its checklist is clear.");
    case "SE404":
      return new UserError("The year has not ended yet.");
    case "SE405":
      return new UserError("This year is already closed.");
    case "SE406":
      return new UserError("Close the earlier year first: its income and expenses are still open.");
    case "SE407":
      return new UserError("The year has no income or expenses to close.");
    case "SE408":
      return new UserError("This year is not closed.");
    case "SE409":
      return new UserError("A later year is closed. Undo that close first.");
    case "SE400":
      return new UserError("Say why, in 3 to 300 characters.");
    case "SE432":
    case "SE012": {
      const e = error as { message?: string; cause?: { message?: string } };
      const account = /account (\S+) is archived/.exec(e.cause?.message ?? e.message ?? "")?.[1];
      return new UserError(`Account ${account ?? "with a balance for the year"} is archived. Restore it under Chart of accounts, then close the year.`);
    }
    case "SE064":
      return new UserError("The chart of accounts has no Retained earnings account.");
    case "42501":
      return new UserError("Only an owner or an accountant who works in every branch closes a year; only an owner undoes a close.");
  }
  return error;
}

/** Closes the fiscal year that starts on `yearStart`. Returns the closing journal's number. */
export async function closeYear(ctx: TenantContext, yearStart: unknown): Promise<string> {
  if (!can(ctx.role, "year_close.post")) throw new UserError("Only an owner or an accountant can close a year.");
  if (ctx.branchIds !== null) throw new UserError(WHOLE_COMPANY);
  if (!isMonthStart(yearStart)) throw new UserError("That fiscal year is not open in this company.");
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ number: string }>(sql`select app.close_fiscal_year(${yearStart}::date) as number`);
      return row.number;
    });
  } catch (error) {
    throw refusal(error);
  }
}

/** Undoes a year's close with a reversal, with the reason. Owner only. */
export async function undoYearClose(ctx: TenantContext, yearStart: unknown, rawReason: unknown): Promise<void> {
  if (!can(ctx.role, "year_close.undo")) throw new UserError("Only an owner can undo a year's close.");
  if (ctx.branchIds !== null) throw new UserError(WHOLE_COMPANY);
  if (!isMonthStart(yearStart)) throw new UserError("That fiscal year is not open in this company.");
  const read = readReason(rawReason);
  if (!read.ok) throw new UserError(read.reason);
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.undo_fiscal_year_close(${yearStart}::date, ${read.reason})`));
  } catch (error) {
    throw refusal(error);
  }
}
