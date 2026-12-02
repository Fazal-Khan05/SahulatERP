import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { accounts, journals } from "../ledger/schema";
import { branches, tenants } from "../tenant/schema";

// Fixed assets (batch G, 2026-12-03): what the company owns and uses for years (furniture,
// computers, vehicles), each depreciated a little every month. Written only by the database's own
// functions (drizzle/0053_period_close_fixed_assets.sql); the app's role reads.
//
// An asset is put on the register against a journal that already has its cost in the books (a
// supplier bill's line, money out, the opening balances, or any other journal), so registering
// posts nothing. Depreciation is one journal a month for every asset; a disposal posts its own.

/** A kind of asset, with the three accounts its postings go to. */
export const fixedAssetCategories = pgTable(
  "fixed_asset_categories",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text().notNull(),
    // Where the asset's cost stands (an asset account), where its depreciation builds up (an
    // asset account that reads as a minus), and the expense each month's depreciation is.
    costAccountId: uuid("cost_account_id").notNull(),
    accumulatedAccountId: uuid("accumulated_account_id").notNull(),
    expenseAccountId: uuid("expense_account_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("fixed_asset_categories_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("fixed_asset_categories_name_key").on(t.tenantId, sql`lower(${t.name})`),
    foreignKey({ name: "fixed_asset_categories_cost_fk", columns: [t.tenantId, t.costAccountId], foreignColumns: [accounts.tenantId, accounts.id] }),
    foreignKey({ name: "fixed_asset_categories_accumulated_fk", columns: [t.tenantId, t.accumulatedAccountId], foreignColumns: [accounts.tenantId, accounts.id] }),
    foreignKey({ name: "fixed_asset_categories_expense_fk", columns: [t.tenantId, t.expenseAccountId], foreignColumns: [accounts.tenantId, accounts.id] }),
    check("fixed_asset_categories_accounts_differ", sql`${t.costAccountId} <> ${t.accumulatedAccountId}`),
    check("fixed_asset_categories_name_length", sql`char_length(btrim(${t.name})) between 2 and 80 and ${t.name} = btrim(${t.name})`),
  ],
);

/** One asset on the register. Straight line only. */
export const fixedAssets = pgTable(
  "fixed_assets",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    categoryId: uuid("category_id").notNull(),
    name: text().notNull(),
    // Where it is used; none for the whole company.
    branchId: uuid("branch_id"),
    boughtOn: date("bought_on", { mode: "string" }).notNull(),
    cost: numeric({ precision: 20, scale: 4 }).notNull(),
    lifeMonths: integer("life_months").notNull(),
    residual: numeric({ precision: 20, scale: 4 }).notNull(),
    method: text().notNull(),
    // The journal that put its cost in the books, on the category's cost account.
    sourceJournalId: uuid("source_journal_id").notNull(),
    // Depreciation already in the books before it came here (opening balances or a journal by hand).
    depreciationBefore: numeric("depreciation_before", { precision: 20, scale: 4 }).notNull(),
    // The first day of the first month depreciated: the month it was bought or came into the books, the later.
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    // active, disposed, or removed (put on the register by mistake, before any depreciation).
    status: text().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by"),
    removeReason: text("remove_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("fixed_assets_tenant_id_id_key").on(t.tenantId, t.id),
    foreignKey({ name: "fixed_assets_category_fk", columns: [t.tenantId, t.categoryId], foreignColumns: [fixedAssetCategories.tenantId, fixedAssetCategories.id] }),
    foreignKey({ name: "fixed_assets_branch_fk", columns: [t.tenantId, t.branchId], foreignColumns: [branches.tenantId, branches.id] }),
    foreignKey({ name: "fixed_assets_source_fk", columns: [t.tenantId, t.sourceJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    index("fixed_assets_source_idx").on(t.tenantId, t.sourceJournalId),
    check("fixed_assets_name_length", sql`char_length(btrim(${t.name})) between 2 and 120 and ${t.name} = btrim(${t.name})`),
    check("fixed_assets_cost_sane", sql`${t.cost} > 0 and ${t.cost} < 1e14 and ${t.residual} >= 0 and ${t.residual} < ${t.cost}`),
    check("fixed_assets_life_sane", sql`${t.lifeMonths} between 1 and 1200`),
    check("fixed_assets_method_known", sql`${t.method} = 'straight_line'`),
    check("fixed_assets_before_sane", sql`${t.depreciationBefore} >= 0 and ${t.depreciationBefore} <= ${t.cost} - ${t.residual}`),
    check("fixed_assets_starts_month", sql`extract(day from ${t.startsOn}) = 1 and ${t.startsOn} >= date_trunc('month', ${t.boughtOn})::date`),
    check("fixed_assets_status_known", sql`${t.status} in ('active', 'disposed', 'removed')`),
    check(
      "fixed_assets_removed_is_whole",
      sql`(${t.status} = 'removed') = (${t.removedAt} is not null) and (${t.status} = 'removed') = (${t.removedBy} is not null) and (${t.status} = 'removed') = (${t.removeReason} is not null)`,
    ),
    check("fixed_assets_reason_length", sql`char_length(btrim(${t.removeReason})) between 3 and 300`),
  ],
);

/** A month's depreciation: one journal for every asset (DP-2627-00001). */
export const depreciationRuns = pgTable(
  "depreciation_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    // The first day of the month depreciated; the journal is dated its last day.
    month: date({ mode: "string" }).notNull(),
    number: text().notNull(),
    total: numeric({ precision: 20, scale: 4 }).notNull(),
    // None when nothing was left to depreciate that month.
    journalId: uuid("journal_id"),
    // posted or cancelled.
    status: text().notNull(),
    reversalJournalId: uuid("reversal_journal_id"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by"),
    cancelReason: text("cancel_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("depreciation_runs_tenant_id_id_key").on(t.tenantId, t.id),
    unique("depreciation_runs_number_key").on(t.tenantId, t.number),
    uniqueIndex("depreciation_runs_one_posted_key").on(t.tenantId, t.month).where(sql`${t.status} = 'posted'`),
    foreignKey({ name: "depreciation_runs_journal_fk", columns: [t.tenantId, t.journalId], foreignColumns: [journals.tenantId, journals.id] }),
    foreignKey({ name: "depreciation_runs_reversal_fk", columns: [t.tenantId, t.reversalJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    check("depreciation_runs_month_first_day", sql`extract(day from ${t.month}) = 1`),
    check("depreciation_runs_number_format", sql`${t.number} ~ '^DP-[0-9]{4}-[0-9]{5,}$'`),
    check("depreciation_runs_total_sane", sql`${t.total} >= 0 and ${t.total} < 1e14 and (${t.total} = 0) = (${t.journalId} is null)`),
    check("depreciation_runs_status_known", sql`${t.status} in ('posted', 'cancelled')`),
    check(
      "depreciation_runs_cancelled_is_whole",
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.status} = 'cancelled') = (${t.cancelledBy} is not null) and (${t.status} = 'cancelled') = (${t.cancelReason} is not null)
        and (${t.reversalJournalId} is null or ${t.status} = 'cancelled') and (${t.status} <> 'cancelled' or ${t.journalId} is null or ${t.reversalJournalId} is not null)`,
    ),
    check("depreciation_runs_reason_length", sql`char_length(btrim(${t.cancelReason})) between 3 and 300`),
  ],
);

/** What one month's run charged on one asset. */
export const depreciationRunLines = pgTable(
  "depreciation_run_lines",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    runId: uuid("run_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    amount: numeric({ precision: 20, scale: 4 }).notNull(),
  },
  (t) => [
    unique("depreciation_run_lines_tenant_id_id_key").on(t.tenantId, t.id),
    unique("depreciation_run_lines_asset_key").on(t.tenantId, t.runId, t.assetId),
    foreignKey({ name: "depreciation_run_lines_run_fk", columns: [t.tenantId, t.runId], foreignColumns: [depreciationRuns.tenantId, depreciationRuns.id] }),
    foreignKey({ name: "depreciation_run_lines_asset_fk", columns: [t.tenantId, t.assetId], foreignColumns: [fixedAssets.tenantId, fixedAssets.id] }),
    index("depreciation_run_lines_asset_idx").on(t.tenantId, t.assetId),
    check("depreciation_run_lines_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e14`),
  ],
);

/** An asset sold or written off, with the gain or loss it made (AD-2627-00001). */
export const fixedAssetDisposals = pgTable(
  "fixed_asset_disposals",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    assetId: uuid("asset_id").notNull(),
    number: text().notNull(),
    disposedOn: date("disposed_on", { mode: "string" }).notNull(),
    // sold or written_off.
    kind: text().notNull(),
    // What it was sold for, and the cash or bank account it came into.
    proceeds: numeric({ precision: 20, scale: 4 }).notNull(),
    moneyAccountId: uuid("money_account_id"),
    // Its depreciation to the day, and the gain (or, below nil, the loss).
    accumulated: numeric({ precision: 20, scale: 4 }).notNull(),
    gain: numeric({ precision: 20, scale: 4 }).notNull(),
    journalId: uuid("journal_id").notNull(),
    memo: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("fixed_asset_disposals_tenant_id_id_key").on(t.tenantId, t.id),
    unique("fixed_asset_disposals_number_key").on(t.tenantId, t.number),
    unique("fixed_asset_disposals_asset_key").on(t.tenantId, t.assetId),
    foreignKey({ name: "fixed_asset_disposals_asset_fk", columns: [t.tenantId, t.assetId], foreignColumns: [fixedAssets.tenantId, fixedAssets.id] }),
    foreignKey({ name: "fixed_asset_disposals_money_fk", columns: [t.tenantId, t.moneyAccountId], foreignColumns: [accounts.tenantId, accounts.id] }),
    foreignKey({ name: "fixed_asset_disposals_journal_fk", columns: [t.tenantId, t.journalId], foreignColumns: [journals.tenantId, journals.id] }),
    check("fixed_asset_disposals_kind_known", sql`${t.kind} in ('sold', 'written_off')`),
    check("fixed_asset_disposals_number_format", sql`${t.number} ~ '^AD-[0-9]{4}-[0-9]{5,}$'`),
    check(
      "fixed_asset_disposals_proceeds_sane",
      sql`${t.proceeds} >= 0 and ${t.proceeds} < 1e14 and (${t.kind} = 'sold') = (${t.proceeds} > 0) and (${t.proceeds} > 0) = (${t.moneyAccountId} is not null)`,
    ),
    check("fixed_asset_disposals_memo_length", sql`char_length(btrim(${t.memo})) between 1 and 300`),
  ],
);
