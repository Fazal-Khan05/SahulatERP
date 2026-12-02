import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError } from "@/lib/errors";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { register, type Register } from "./rules";

// Fixed assets (batch G): the register, what is waiting to be put on it, the categories, the
// monthly runs and the register report. Read under row-level security by the owner, an accountant
// and the auditor who work in every branch.

const exact = (value: string | null | undefined) => new Decimal(value ?? "0");

export function requireFixedAssets(ctx: TenantContext): void {
  if (!can(ctx.role, "fixed_asset.read")) throw new UserError("Only an owner, an accountant or an auditor can see the fixed assets.");
  if (ctx.branchIds !== null) throw new UserError("The fixed assets are kept by someone who works in every branch.");
}

export type CategoryRow = { id: string; name: string; cost: string; costAccountId: string; accumulated: string; expense: string };

export async function listCategories(ctx: TenantContext): Promise<CategoryRow[]> {
  requireFixedAssets(ctx);
  return withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<CategoryRow>(sql`
      select c.id, c.name, ca.code || ' ' || ca.name as cost, c.cost_account_id as "costAccountId",
             aa.code || ' ' || aa.name as accumulated, ea.code || ' ' || ea.name as expense
      from public.fixed_asset_categories c
      join public.accounts ca on ca.tenant_id = c.tenant_id and ca.id = c.cost_account_id
      join public.accounts aa on aa.tenant_id = c.tenant_id and aa.id = c.accumulated_account_id
      join public.accounts ea on ea.tenant_id = c.tenant_id and ea.id = c.expense_account_id
      where c.tenant_id = ${ctx.tenantId} order by c.name`),
  );
}

/** The accounts a category may name, as the database allows them (app.fixed_asset_account). */
export async function listCategoryAccounts(ctx: TenantContext): Promise<{ assets: { id: string; label: string }[]; expenses: { id: string; label: string }[] }> {
  requireFixedAssets(ctx);
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ id: string; label: string; type: string }>(sql`
      select a.id, a.code || ' ' || a.name as label, a.type from public.accounts a
      where a.tenant_id = ${ctx.tenantId} and not a.is_group and not a.is_control and a.control_type is null and a.archived_at is null and a.type in ('asset', 'expense')
      order by a.code`),
  );
  return { assets: rows.filter((r) => r.type === "asset").map(({ id, label }) => ({ id, label })), expenses: rows.filter((r) => r.type === "expense").map(({ id, label }) => ({ id, label })) };
}

export type AssetRow = {
  id: string;
  name: string;
  category: string;
  branch: string | null;
  boughtOn: string;
  cost: Decimal;
  accumulated: Decimal;
  bookValue: Decimal;
  lifeMonths: number;
  residual: Decimal;
  startsOn: string;
  status: "active" | "disposed" | "removed";
};

type RawAssetRow = { id: string; name: string; category: string; branch: string | null; bought_on: string; cost: string; accumulated: string; life_months: number; residual: string; starts_on: string; status: AssetRow["status"] };
const toAsset = (r: RawAssetRow): AssetRow => ({
  id: r.id,
  name: r.name,
  category: r.category,
  branch: r.branch,
  boughtOn: r.bought_on,
  cost: exact(r.cost),
  accumulated: exact(r.accumulated),
  bookValue: exact(r.cost).minus(exact(r.accumulated)),
  lifeMonths: Number(r.life_months),
  residual: exact(r.residual),
  startsOn: r.starts_on,
  status: r.status,
});

const ASSET_COLUMNS = sql`
  f.id, f.name, c.name as category, b.name as branch, f.bought_on::text, f.cost::text, f.life_months, f.residual::text, f.starts_on::text, f.status,
  (f.depreciation_before + coalesce((select sum(l.amount) from public.depreciation_run_lines l join public.depreciation_runs r on r.tenant_id = l.tenant_id and r.id = l.run_id
     where l.tenant_id = f.tenant_id and l.asset_id = f.id and r.status = 'posted'), 0))::text as accumulated`;

/** Every asset on the register, in use first, newest bought first. */
export async function listAssets(ctx: TenantContext): Promise<AssetRow[]> {
  requireFixedAssets(ctx);
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<RawAssetRow>(sql`
      select ${ASSET_COLUMNS}
      from public.fixed_assets f
      join public.fixed_asset_categories c on c.tenant_id = f.tenant_id and c.id = f.category_id
      left join public.branches b on b.tenant_id = f.tenant_id and b.id = f.branch_id
      where f.tenant_id = ${ctx.tenantId}
      order by (f.status = 'active') desc, f.bought_on desc, f.name limit 500`),
  );
  return rows.map(toAsset);
}

export type AssetDetail = AssetRow & {
  source: { journalId: string; number: string | null; sourceType: string; date: string };
  depreciationBefore: Decimal;
  removeReason: string | null;
  charges: { number: string; month: string; amount: Decimal; status: "posted" | "cancelled" }[];
  disposal: { number: string; date: string; kind: "sold" | "written_off"; proceeds: Decimal; accumulated: Decimal; gain: Decimal; memo: string | null } | null;
};

export async function getAsset(ctx: TenantContext, id: string): Promise<AssetDetail | null> {
  requireFixedAssets(ctx);
  if (!isUuid(id)) return null;
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [row] = await tx.execute<RawAssetRow & { journal_id: string; number: string | null; source_type: string; journal_date: string; depreciation_before: string; remove_reason: string | null }>(sql`
      select ${ASSET_COLUMNS}, j.id as journal_id, j.document_number as number, j.source_type, j.journal_date::text, f.depreciation_before::text, f.remove_reason
      from public.fixed_assets f
      join public.fixed_asset_categories c on c.tenant_id = f.tenant_id and c.id = f.category_id
      join public.journals j on j.tenant_id = f.tenant_id and j.id = f.source_journal_id
      left join public.branches b on b.tenant_id = f.tenant_id and b.id = f.branch_id
      where f.tenant_id = ${ctx.tenantId} and f.id = ${id}::uuid`);
    if (!row) return null;
    const charges = await tx.execute<{ number: string; month: string; amount: string; status: "posted" | "cancelled" }>(sql`
      select r.number, r.month::text, l.amount::text, r.status from public.depreciation_run_lines l
      join public.depreciation_runs r on r.tenant_id = l.tenant_id and r.id = l.run_id
      where l.tenant_id = ${ctx.tenantId} and l.asset_id = ${id}::uuid order by r.month, r.created_at`);
    const [disposal] = await tx.execute<{ number: string; disposed_on: string; kind: "sold" | "written_off"; proceeds: string; accumulated: string; gain: string; memo: string | null }>(sql`
      select number, disposed_on::text, kind, proceeds::text, accumulated::text, gain::text, memo from public.fixed_asset_disposals
      where tenant_id = ${ctx.tenantId} and asset_id = ${id}::uuid`);
    return {
      ...toAsset(row),
      source: { journalId: row.journal_id, number: row.number, sourceType: row.source_type, date: row.journal_date },
      depreciationBefore: exact(row.depreciation_before),
      removeReason: row.remove_reason,
      charges: charges.map((c) => ({ number: c.number, month: c.month, amount: exact(c.amount), status: c.status })),
      disposal: disposal
        ? { number: disposal.number, date: disposal.disposed_on, kind: disposal.kind, proceeds: exact(disposal.proceeds), accumulated: exact(disposal.accumulated), gain: exact(disposal.gain), memo: disposal.memo }
        : null,
    };
  });
}

export type Unregistered = { journalId: string; date: string; number: string | null; sourceType: string; memo: string | null; accountId: string; account: string; left: Decimal };

/**
 * Purchases whose cost is in the books on a category's cost account and not (all) on the register
 * yet: a supplier bill's line, money out, the opening balances, a journal by hand. Newest first.
 */
export async function listUnregistered(ctx: TenantContext): Promise<Unregistered[]> {
  requireFixedAssets(ctx);
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ journal_id: string; journal_date: string; number: string | null; source_type: string; memo: string | null; account_id: string; account: string; left: string }>(sql`
      with cost_accounts as (select distinct cost_account_id as account_id from public.fixed_asset_categories where tenant_id = ${ctx.tenantId}),
      put as (
        select l.journal_id, l.account_id, sum(l.debit - l.credit) as amount from public.journal_lines l
        join cost_accounts k on k.account_id = l.account_id
        where l.tenant_id = ${ctx.tenantId} group by l.journal_id, l.account_id having sum(l.debit - l.credit) > 0),
      taken as (
        select f.source_journal_id as journal_id, c.cost_account_id as account_id, sum(f.cost) as amount from public.fixed_assets f
        join public.fixed_asset_categories c on c.tenant_id = f.tenant_id and c.id = f.category_id
        where f.tenant_id = ${ctx.tenantId} and f.status <> 'removed' group by f.source_journal_id, c.cost_account_id)
      select j.id as journal_id, j.journal_date::text, j.document_number as number, j.source_type, j.memo, p.account_id, a.code || ' ' || a.name as account,
             (p.amount - coalesce(t.amount, 0))::text as left
      from put p
      join public.journals j on j.tenant_id = ${ctx.tenantId} and j.id = p.journal_id
      join public.accounts a on a.tenant_id = ${ctx.tenantId} and a.id = p.account_id
      left join taken t on t.journal_id = p.journal_id and t.account_id = p.account_id
      where p.amount - coalesce(t.amount, 0) > 0
        and j.source_type not in ('reversal', 'year_close', 'depreciation_run', 'asset_disposal')
        and not exists (select 1 from public.journals r where r.tenant_id = j.tenant_id and r.reverses_journal_id = j.id)
      order by j.journal_date desc, j.document_number desc nulls last limit 200`),
  );
  return rows.map((r) => ({ journalId: r.journal_id, date: r.journal_date, number: r.number, sourceType: r.source_type, memo: r.memo, accountId: r.account_id, account: r.account, left: exact(r.left) }));
}

/** One purchase waiting for the register, for the form that puts an asset on it. */
export async function getUnregistered(ctx: TenantContext, journalId: string, accountId: string): Promise<Unregistered | null> {
  if (!isUuid(journalId) || !isUuid(accountId)) return null;
  return (await listUnregistered(ctx)).find((row) => row.journalId === journalId && row.accountId === accountId) ?? null;
}

export type RunRow = { id: string; month: string; number: string; total: Decimal; status: "posted" | "cancelled"; journalId: string | null; cancelReason: string | null; assets: number };

export async function listRuns(ctx: TenantContext): Promise<RunRow[]> {
  requireFixedAssets(ctx);
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ id: string; month: string; number: string; total: string; status: "posted" | "cancelled"; journal_id: string | null; cancel_reason: string | null; assets: number }>(sql`
      select r.id, r.month::text, r.number, r.total::text, r.status, r.journal_id, r.cancel_reason,
             (select count(*)::int from public.depreciation_run_lines l where l.tenant_id = r.tenant_id and l.run_id = r.id) as assets
      from public.depreciation_runs r where r.tenant_id = ${ctx.tenantId} order by r.month desc, r.created_at desc limit 120`),
  );
  return rows.map((r) => ({ id: r.id, month: r.month, number: r.number, total: exact(r.total), status: r.status, journalId: r.journal_id, cancelReason: r.cancel_reason, assets: Number(r.assets) }));
}

/** Months depreciation can be run for: ended, open, and after the last month run. Oldest first. */
export async function listRunnableMonths(ctx: TenantContext, today: string): Promise<string[]> {
  requireFixedAssets(ctx);
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ month: string }>(sql`
      select p.starts_on::text as month from public.fiscal_periods p
      where p.tenant_id = ${ctx.tenantId} and p.locked_at is null and p.ends_on <= ${today}::date
        and not exists (select 1 from public.depreciation_runs r where r.tenant_id = p.tenant_id and r.status = 'posted' and r.month >= p.starts_on)
      order by p.starts_on`),
  );
  return rows.map((r) => r.month);
}

/** The lines of one of this screen's journals. */
export async function getJournalLines(ctx: TenantContext, journalId: string | null): Promise<{ account: string; debit: Decimal; credit: Decimal; description: string | null }[]> {
  requireFixedAssets(ctx);
  if (!journalId || !isUuid(journalId)) return [];
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ account: string; debit: string; credit: string; description: string | null }>(sql`
      select a.code || ' ' || a.name as account, l.debit::text, l.credit::text, l.description
      from public.journal_lines l join public.accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
      where l.tenant_id = ${ctx.tenantId} and l.journal_id = ${journalId}::uuid order by l.line_no`),
  );
  return rows.map((r) => ({ account: r.account, debit: exact(r.debit), credit: exact(r.credit), description: r.description }));
}

/**
 * The register as at the end of a day: every asset in the books by then and not yet gone, with its
 * depreciation to that day, by category; and the ledger's balances on the categories' accounts.
 */
export async function getRegister(ctx: TenantContext, asAt: string): Promise<Register> {
  requireFixedAssets(ctx);
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const assets = await tx.execute<{ id: string; name: string; category: string; branch: string | null; bought_on: string; cost: string; accumulated: string }>(sql`
      select f.id, f.name, c.name as category, b.name as branch, f.bought_on::text, f.cost::text,
        (f.depreciation_before + coalesce((select sum(l.amount) from public.depreciation_run_lines l join public.depreciation_runs r on r.tenant_id = l.tenant_id and r.id = l.run_id
           where l.tenant_id = f.tenant_id and l.asset_id = f.id and r.status = 'posted' and (r.month + interval '1 month' - interval '1 day')::date <= ${asAt}::date), 0))::text as accumulated
      from public.fixed_assets f
      join public.fixed_asset_categories c on c.tenant_id = f.tenant_id and c.id = f.category_id
      join public.journals j on j.tenant_id = f.tenant_id and j.id = f.source_journal_id
      left join public.branches b on b.tenant_id = f.tenant_id and b.id = f.branch_id
      where f.tenant_id = ${ctx.tenantId} and f.status <> 'removed' and j.journal_date <= ${asAt}::date
        and not exists (select 1 from public.fixed_asset_disposals d where d.tenant_id = f.tenant_id and d.asset_id = f.id and d.disposed_on <= ${asAt}::date)`);
    const [books] = await tx.execute<{ cost: string; accumulated: string }>(sql`
      with cost_accounts as (select distinct cost_account_id as id from public.fixed_asset_categories where tenant_id = ${ctx.tenantId}),
           accumulated_accounts as (select distinct accumulated_account_id as id from public.fixed_asset_categories where tenant_id = ${ctx.tenantId})
      select
        coalesce((select sum(l.debit - l.credit) from public.journal_lines l join public.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id
                  where l.tenant_id = ${ctx.tenantId} and j.journal_date <= ${asAt}::date and l.account_id in (select id from cost_accounts)), 0)::text as cost,
        coalesce((select sum(l.credit - l.debit) from public.journal_lines l join public.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id
                  where l.tenant_id = ${ctx.tenantId} and j.journal_date <= ${asAt}::date and l.account_id in (select id from accumulated_accounts)), 0)::text as accumulated`);
    return register(
      assets.map((a) => ({ id: a.id, name: a.name, category: a.category, branch: a.branch, boughtOn: a.bought_on, cost: exact(a.cost), accumulated: exact(a.accumulated) })),
      exact(books.cost),
      exact(books.accumulated),
    );
  });
}
