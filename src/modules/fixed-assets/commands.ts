import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { isMonthStart, periodName, periodRefusal } from "@/modules/numbering/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { readAsset, readCategory, readDisposal, type RawAsset, type RawCategory, type RawDisposal } from "./rules";

// Fixed assets (batch G). Nothing here writes a row: each command asks the database's own
// function, which writes the register, the journal and the audit rows in one act, or refuses
// (drizzle/0053_period_close_fixed_assets.sql).

function requireManager(ctx: TenantContext): void {
  if (!can(ctx.role, "fixed_asset.manage")) throw new UserError("Only an owner or an accountant keeps the fixed assets.");
  if (ctx.branchIds !== null) throw new UserError("The fixed assets are kept by someone who works in every branch.");
}

const MESSAGES: Record<string, string> = {
  SE400: "Say why, in 3 to 300 characters.",
  SE404: "That month has not ended yet.",
  SE410: "Choose accounts in use that no other form keeps: assets for cost and accumulated depreciation, an expense for depreciation.",
  SE411: "That name will not do, or a category of that name is already there.",
  SE412: "That is not in this company.",
  SE413: "Choose one of the company's branches, or the whole company.",
  SE414: "That date will not do: not after today, and not before the asset came into the books.",
  SE415: "Check the figures: a cost above nil, a residual value below it, a life of 1 to 1,200 months.",
  SE416: "The purchase behind it has been cancelled or reversed, so it cannot stand behind an asset.",
  SE417: "Depreciation already charged is given only with the opening balances or a journal by hand, and only up to what that journal put on the accumulated depreciation account.",
  SE418: "That purchase's cost on the account is already on the register.",
  SE419: "This form was already sent with other figures, and recorded then. Reload the page.",
  SE420: "The asset is no longer on the register as in use.",
  SE421: "Depreciation has been charged on it: dispose of it instead.",
  SE422: "Depreciation has already been run for that month.",
  SE423: "Choose a month.",
  SE425: "Depreciation has been run for a later month.",
  SE426: "That run has already been cancelled.",
  SE428: "An asset that run charged has since been sold or written off, so the run stays.",
  SE429: "Sold: enter what for and the cash or bank account it came into. Written off: for nothing.",
  SE331: "Choose one of the company's cash or bank accounts that is in use.",
  SE012: "One of the category's accounts is archived. Restore it under Chart of accounts first.",
  SE064: "The chart of accounts has no account for a disposal's gain or loss (4210).",
  "23505": "A category of that name is already there.",
  "22P02": "That is not in this company.",
  "42501": "Only an owner or an accountant who works in every branch keeps the fixed assets.",
};

function refusal(error: unknown, date: string | null): unknown {
  if (error instanceof UserError) return error;
  const code = pgCode(error);
  // The database names the month or the account in its message.
  const e = error as { message?: string; cause?: { message?: string } };
  const message = e.cause?.message ?? e.message ?? "";
  if (code === "SE430") {
    const month = /for (\w+ \d{4})/.exec(message)?.[1];
    return new UserError(`Depreciation was charged on it for ${month ?? "that month or later"}. It goes after that month, or that month's run is cancelled first.`);
  }
  if (code === "SE432") {
    const account = /account (\S+) is archived/.exec(message)?.[1];
    return new UserError(`Account ${account ?? "one of the category's accounts"} is archived. Restore it under Chart of accounts first.`);
  }
  if (date && (code === "SE001" || code === "SE002")) return new UserError(periodRefusal(code, date)!);
  if (code && MESSAGES[code]) return new UserError(MESSAGES[code]);
  return error;
}

export async function addCategory(ctx: TenantContext, raw: RawCategory): Promise<string> {
  requireManager(ctx);
  const read = readCategory(raw);
  if (!read.ok) throw new UserError(read.reason);
  const c = read.value;
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ id: string }>(sql`select app.add_fixed_asset_category(${c.name}, ${c.costAccountId}::uuid, ${c.accumulatedAccountId}::uuid, ${c.expenseAccountId}::uuid) as id`);
      return row.id;
    });
  } catch (error) {
    throw refusal(error, null);
  }
}

/** The usual three categories on the standard chart's accounts. Returns how many were added. */
export async function addUsualCategories(ctx: TenantContext): Promise<number> {
  requireManager(ctx);
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ added: number }>(sql`select app.add_usual_fixed_asset_categories() as added`);
      return Number(row.added);
    });
  } catch (error) {
    throw refusal(error, null);
  }
}

/** Puts an asset on the register. Sent twice from the same form, it is recorded once. Returns its id. */
export async function registerAsset(ctx: TenantContext, raw: RawAsset & { clientKey?: unknown }): Promise<string> {
  requireManager(ctx);
  const read = readAsset(raw, todayIso(new Date()));
  if (!read.ok) throw new UserError(read.reason);
  const a = read.value;
  const key = isUuid(raw.clientKey) ? raw.clientKey : randomUUID();
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ id: string }>(sql`
        select app.register_fixed_asset(${key}::uuid, ${a.categoryId}::uuid, ${a.name}, ${a.branchId}::uuid, ${a.boughtOn}::date, ${a.cost.toFixed(2)}::numeric,
          ${a.lifeMonths}::integer, ${a.residual.toFixed(2)}::numeric, ${a.sourceJournalId}::uuid, ${a.depreciationBefore.toFixed(2)}::numeric) as id`);
      return row.id;
    });
  } catch (error) {
    throw refusal(error, null);
  }
}

/** Takes off the register an asset put there by mistake, before any depreciation. */
export async function removeAsset(ctx: TenantContext, id: unknown, reason: unknown): Promise<void> {
  requireManager(ctx);
  if (!isUuid(id)) throw new UserError("That is not in this company.");
  const why = typeof reason === "string" ? reason.trim().replace(/\s+/g, " ") : "";
  if (why.length < 3 || why.length > 300) throw new UserError("Say why it is taken off the register, in 3 to 300 characters.");
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.remove_fixed_asset(${id}::uuid, ${why})`));
  } catch (error) {
    throw refusal(error, null);
  }
}

/** Depreciates every asset for the month that starts `month`. Returns the run's number. */
export async function runDepreciation(ctx: TenantContext, month: unknown): Promise<string> {
  requireManager(ctx);
  if (!isMonthStart(month)) throw new UserError("Choose a month.");
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ number: string }>(sql`select app.run_depreciation(${month}::date) as number`);
      return row.number;
    });
  } catch (error) {
    const code = pgCode(error);
    if (code === "SE002") throw new UserError(`${periodName(month)} is locked. Depreciation is run before the month is locked.`);
    throw refusal(error, month);
  }
}

/** Cancels the latest month's run with a reversal, with the reason. */
export async function cancelRun(ctx: TenantContext, id: unknown, reason: unknown): Promise<void> {
  requireManager(ctx);
  if (!isUuid(id)) throw new UserError("That is not in this company.");
  const why = typeof reason === "string" ? reason.trim().replace(/\s+/g, " ") : "";
  if (why.length < 3 || why.length > 300) throw new UserError("Say why the run is cancelled, in 3 to 300 characters.");
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.cancel_depreciation_run(${id}::uuid, ${why})`));
  } catch (error) {
    if (pgCode(error) === "SE002") throw new UserError("That month is locked: its run stays.");
    throw refusal(error, null);
  }
}

/** An asset sold or written off. Sent twice from the same form, it is recorded once. Returns the disposal's number. */
export async function disposeAsset(ctx: TenantContext, assetId: unknown, raw: RawDisposal & { clientKey?: unknown }): Promise<string> {
  requireManager(ctx);
  if (!isUuid(assetId)) throw new UserError("That is not in this company.");
  const read = readDisposal(raw, todayIso(new Date()));
  if (!read.ok) throw new UserError(read.reason);
  const d = read.value;
  const key = isUuid(raw.clientKey) ? raw.clientKey : randomUUID();
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ number: string }>(sql`
        select app.dispose_fixed_asset(${key}::uuid, ${assetId}::uuid, ${d.date}::date, ${d.kind}, ${d.proceeds.toFixed(2)}::numeric, ${d.moneyAccountId}::uuid, ${d.memo}) as number`);
      return row.number;
    });
  } catch (error) {
    throw refusal(error, d.date);
  }
}
