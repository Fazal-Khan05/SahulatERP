import Decimal from "decimal.js";
import { readRupees } from "@/modules/cash-bank/rules";
import { isIsoDate } from "@/modules/currencies/rules";

// Fixed assets (batch G): what is typed, cleaned, or the first thing that is wrong in plain words;
// the straight-line arithmetic as the database does it (app.depreciation_due in
// drizzle/0053_period_close_fixed_assets.sql); and the register report's totals against the books.

const ZERO = new Decimal(0);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const tidy = (value: unknown) => text(value).replace(/\s+/g, " ");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

/** An amount that may be nil: blank is nil. */
function readRupeesOrNil(input: unknown): Read<Decimal> {
  if (text(input) === "" || text(input).replace(/,/g, "") === "0") return { ok: true, value: ZERO };
  const read = readRupees(input);
  return read.ok ? { ok: true, value: read.amount } : read;
}

export type RawCategory = { name?: unknown; costAccountId?: unknown; accumulatedAccountId?: unknown; expenseAccountId?: unknown };
export type Category = { name: string; costAccountId: string; accumulatedAccountId: string; expenseAccountId: string };

export function readCategory(raw: RawCategory): Read<Category> {
  const name = tidy(raw.name);
  if ([...name].length < 2 || [...name].length > 80) return { ok: false, reason: "Name the category in 2 to 80 characters, such as Vehicles." };
  const [cost, accumulated, expense] = [text(raw.costAccountId), text(raw.accumulatedAccountId), text(raw.expenseAccountId)];
  if (!UUID.test(cost)) return { ok: false, reason: "Choose the account the assets' cost stands in." };
  if (!UUID.test(accumulated)) return { ok: false, reason: "Choose the account their depreciation builds up in." };
  if (!UUID.test(expense)) return { ok: false, reason: "Choose the expense account depreciation goes to." };
  if (cost === accumulated) return { ok: false, reason: "Cost and accumulated depreciation are two different accounts." };
  return { ok: true, value: { name, costAccountId: cost, accumulatedAccountId: accumulated, expenseAccountId: expense } };
}

export type RawAsset = {
  categoryId?: unknown;
  name?: unknown;
  branchId?: unknown;
  boughtOn?: unknown;
  cost?: unknown;
  lifeMonths?: unknown;
  residual?: unknown;
  sourceJournalId?: unknown;
  depreciationBefore?: unknown;
};
export type Asset = {
  categoryId: string;
  name: string;
  branchId: string | null;
  boughtOn: string;
  cost: Decimal;
  lifeMonths: number;
  residual: Decimal;
  sourceJournalId: string;
  depreciationBefore: Decimal;
};

export function readAsset(raw: RawAsset, today: string): Read<Asset> {
  const sourceJournalId = text(raw.sourceJournalId);
  if (!UUID.test(sourceJournalId)) return { ok: false, reason: "Choose the purchase the asset was bought with." };
  const categoryId = text(raw.categoryId);
  if (!UUID.test(categoryId)) return { ok: false, reason: "Choose the asset's category." };
  const name = tidy(raw.name);
  if ([...name].length < 2 || [...name].length > 120) return { ok: false, reason: "Name the asset in 2 to 120 characters, such as Suzuki Bolan LEA-1234." };
  const branch = text(raw.branchId);
  if (branch !== "" && !UUID.test(branch)) return { ok: false, reason: "Choose a branch, or the whole company." };
  if (!isIsoDate(raw.boughtOn)) return { ok: false, reason: "Enter the day it was bought." };
  if (raw.boughtOn > today) return { ok: false, reason: "The day it was bought has not come yet." };
  const cost = readRupees(raw.cost);
  if (!cost.ok) return cost;
  const lifeText = text(raw.lifeMonths);
  if (!/^\d{1,4}$/.test(lifeText) || Number(lifeText) < 1 || Number(lifeText) > 1200) return { ok: false, reason: "Enter its useful life in months, 1 to 1,200, such as 60 for five years." };
  const residual = readRupeesOrNil(raw.residual);
  if (!residual.ok) return residual;
  if (residual.value.gte(cost.amount)) return { ok: false, reason: "What it will be worth at the end must be less than its cost." };
  const before = readRupeesOrNil(raw.depreciationBefore);
  if (!before.ok) return before;
  if (before.value.gt(cost.amount.minus(residual.value))) return { ok: false, reason: "Depreciation already charged cannot be more than cost less what it will be worth at the end." };
  return {
    ok: true,
    value: { categoryId, name, branchId: branch || null, boughtOn: raw.boughtOn, cost: cost.amount, lifeMonths: Number(lifeText), residual: residual.value, sourceJournalId, depreciationBefore: before.value },
  };
}

export type RawDisposal = { date?: unknown; kind?: unknown; proceeds?: unknown; moneyAccountId?: unknown; memo?: unknown };
export type Disposal = { date: string; kind: "sold" | "written_off"; proceeds: Decimal; moneyAccountId: string | null; memo: string | null };

export function readDisposal(raw: RawDisposal, today: string): Read<Disposal> {
  if (!isIsoDate(raw.date)) return { ok: false, reason: "Enter the day it went." };
  if (raw.date > today) return { ok: false, reason: "That date has not come yet." };
  const memo = tidy(raw.memo);
  if ([...memo].length > 300) return { ok: false, reason: "The note: use at most 300 characters." };
  if (raw.kind === "written_off") return { ok: true, value: { date: raw.date, kind: "written_off", proceeds: ZERO, moneyAccountId: null, memo: memo || null } };
  if (raw.kind !== "sold") return { ok: false, reason: "Choose whether it was sold or written off." };
  const proceeds = readRupees(raw.proceeds);
  if (!proceeds.ok) return { ok: false, reason: "Enter what it was sold for, or choose written off." };
  const money = text(raw.moneyAccountId);
  if (!UUID.test(money)) return { ok: false, reason: "Choose the cash or bank account the money came into." };
  return { ok: true, value: { date: raw.date, kind: "sold", proceeds: proceeds.amount, moneyAccountId: money, memo: memo || null } };
}

/** Months from the month `startsOn` falls in to the month `month` falls in, both counted. */
export function monthsInUse(startsOn: string, month: string): number {
  const [sy, sm] = startsOn.split("-").map(Number);
  const [my, mm] = month.split("-").map(Number);
  return Math.max(0, (my - sy) * 12 + (mm - sm) + 1);
}

export type Schedule = { cost: Decimal; residual: Decimal; lifeMonths: number; depreciationBefore: Decimal; startsOn: string };

/** A month's straight-line depreciation, before rounding: (cost - residual) / life. */
export function monthlyDepreciation(asset: Schedule): Decimal {
  return asset.cost.minus(asset.residual).div(asset.lifeMonths);
}

/**
 * What an asset's depreciation should have come to by the end of `month`: what it had before, and
 * (cost - residual) x months in use / life, to the paisa, never past cost less residual. A month's
 * run charges the difference between this and what it has had.
 */
export function depreciationTarget(asset: Schedule, month: string): Decimal {
  const depreciable = asset.cost.minus(asset.residual);
  const months = monthsInUse(asset.startsOn, month);
  const target = asset.depreciationBefore.plus(depreciable.times(months).div(asset.lifeMonths).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
  return Decimal.min(depreciable, target);
}

export type RegisterAsset = {
  id: string;
  name: string;
  category: string;
  branch: string | null;
  boughtOn: string;
  cost: Decimal;
  accumulated: Decimal;
};

export type RegisterCategory = { category: string; assets: (RegisterAsset & { bookValue: Decimal })[]; cost: Decimal; accumulated: Decimal; bookValue: Decimal };

export type Register = {
  categories: RegisterCategory[];
  cost: Decimal;
  accumulated: Decimal;
  bookValue: Decimal;
  /** What the ledger holds on the categories' accounts, and the ledger less the register. */
  booksCost: Decimal;
  booksAccumulated: Decimal;
  costDifference: Decimal;
  accumulatedDifference: Decimal;
};

const sum = (values: readonly Decimal[]) => values.reduce((total, value) => total.plus(value), ZERO);

/**
 * The register as at a day, by category, against the books: `booksCost` is the debit balance of
 * the categories' cost accounts and `booksAccumulated` the credit balance of their accumulated
 * depreciation accounts, each account counted once however many categories share it.
 */
export function register(assets: readonly RegisterAsset[], booksCost: Decimal, booksAccumulated: Decimal): Register {
  const names = [...new Set(assets.map((asset) => asset.category))].sort((a, b) => a.localeCompare(b));
  const categories = names.map((category) => {
    const rows = assets
      .filter((asset) => asset.category === category)
      .map((asset) => ({ ...asset, bookValue: asset.cost.minus(asset.accumulated) }))
      .sort((a, b) => a.boughtOn.localeCompare(b.boughtOn) || a.name.localeCompare(b.name));
    const cost = sum(rows.map((row) => row.cost));
    const accumulated = sum(rows.map((row) => row.accumulated));
    return { category, assets: rows, cost, accumulated, bookValue: cost.minus(accumulated) };
  });
  const cost = sum(categories.map((c) => c.cost));
  const accumulated = sum(categories.map((c) => c.accumulated));
  return {
    categories,
    cost,
    accumulated,
    bookValue: cost.minus(accumulated),
    booksCost,
    booksAccumulated,
    costDifference: booksCost.minus(cost),
    accumulatedDifference: booksAccumulated.minus(accumulated),
  };
}

/** What a source journal is, in words, from its kind. */
export const SOURCE_WORDS: Record<string, string> = {
  supplier_bill: "Supplier bill",
  money_in_out: "Money out",
  opening_balance: "Opening balances",
  manual_journal: "Journal",
  market_purchase: "Market purchase",
  daily_expense: "Expense",
  expense: "Expense",
};

export const sourceWord = (sourceType: string) => SOURCE_WORDS[sourceType] ?? "Journal";

/** Whether depreciation before may be given with an asset from this kind of journal. */
export const takesDepreciationBefore = (sourceType: string) => sourceType === "opening_balance" || sourceType === "manual_journal";
