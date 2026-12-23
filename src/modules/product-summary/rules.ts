import Decimal from "decimal.js";
import { formatIsoDate } from "@/modules/currencies/rules";
import type { Cell, ReportRow, ReportTable } from "@/modules/reports/rules";
import { monthLabel, readSalesFilter, salesFilterQuery, type SalesFilter } from "@/modules/sales-reports/rules";
import { plainQuantity } from "@/modules/stock-reports/rules";

// Pure rules for the product summary. No I/O.
//
// How much of one product was sold each day, month or year, at the counter and as bulk orders;
// and who bought it. The figures are the sales reports' own: the lines of posted invoices less
// those of posted credit notes, before sales tax, in the item's own unit. A counter sale is an
// invoice made at the counter (src/modules/counter-sales); every other invoice is a bulk order.

export const PRODUCT_SUMMARY = "Product summary";

/** How the period is cut up. */
export const CUTS = { daily: { label: "Daily", heading: "Day" }, monthly: { label: "Monthly", heading: "Month" }, yearly: { label: "Yearly", heading: "Year" } } as const;
export type Cut = keyof typeof CUTS;
export const isCut = (value: unknown): value is Cut => typeof value === "string" && Object.hasOwn(CUTS, value);

/** How the buyers are shown: each sale, or added up by customer. */
export const VIEWS = { sales: "Each sale", customers: "By customer" } as const;
export type View = keyof typeof VIEWS;

/** What the summary of one product was asked for. */
export type ProductFilter = SalesFilter & { itemId: string; by: Cut; view: View };

/** The columns the list of all products can be sorted by. */
export const SORTS = { code: "Code", name: "Name", today: "Today", month: "This month", year: "This year" } as const;
export type Sort = keyof typeof SORTS;
export type ListFilter = { branchId: string | null; sort: Sort; descending: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (value: unknown) => (Array.isArray(value) ? value[0] : value);
const pad = (value: number) => String(value).padStart(2, "0");

/** The day so many days before or after another. */
function shiftDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** "2026-11" moved by so many months. */
function shiftMonths(month: string, months: number): string {
  const [year, number] = month.split("-").map(Number);
  const at = year * 12 + (number - 1) + months;
  return `${String(Math.floor(at / 12)).padStart(4, "0")}-${pad((at % 12) + 1)}`;
}

/** The period shown when none is asked for: the last 30 days, the last 12 months, or the last 5 fiscal years, up to today. */
export function usualPeriod(by: Cut, { yearStart, today }: { yearStart: string; today: string }): { from: string; to: string } {
  if (by === "daily") return { from: shiftDays(today, -29), to: today };
  if (by === "monthly") return { from: `${shiftMonths(today.slice(0, 7), -11)}-01`, to: today };
  return { from: `${Number(yearStart.slice(0, 4)) - 4}${yearStart.slice(4)}`, to: today };
}

/** The product and what to show of it, from the address; null when no product is named. */
export function readProductFilter(raw: Record<string, unknown>, defaults: { yearStart: string; today: string }): ProductFilter | null {
  const item = one(raw.item);
  if (typeof item !== "string" || !UUID.test(item)) return null;
  const by = one(raw.by);
  const cut = isCut(by) ? by : "daily";
  const usual = usualPeriod(cut, defaults);
  return { ...readSalesFilter(raw, { yearStart: usual.from, today: usual.to }), itemId: item.toLowerCase(), by: cut, view: one(raw.view) === "customers" ? "customers" : "sales" };
}

export function productFilterQuery(filter: ProductFilter, extra: Record<string, string> = {}): string {
  return salesFilterQuery(filter, { item: filter.itemId, by: filter.by, view: filter.view, ...extra });
}

/** How the list of all products is sorted; most sold this year first unless asked otherwise. */
export function readListFilter(raw: Record<string, unknown>): ListFilter {
  const sort = one(raw.sort);
  const branch = one(raw.branch);
  const key: Sort = typeof sort === "string" && Object.hasOwn(SORTS, sort) ? (sort as Sort) : "year";
  const order = one(raw.order);
  return { branchId: typeof branch === "string" && UUID.test(branch) ? branch.toLowerCase() : null, sort: key, descending: order === "desc" || (order !== "asc" && key !== "code" && key !== "name") };
}

export function listFilterQuery(filter: ListFilter, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ sort: filter.sort, order: filter.descending ? "desc" : "asc" });
  if (filter.branchId) query.set("branch", filter.branchId);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return query.toString();
}

// ── How much was sold ───────────────────────────────────────────────────────────────────────────

/** What was sold of the product at one time: at the counter, as bulk orders, what came back, and the money less what was given back. */
export type Sold = { counter: Decimal; bulk: Decimal; returned: Decimal; amount: Decimal };
export type DaySold = Sold & { date: string };
export type PeriodSold = Sold & { key: string };

const ZERO = new Decimal(0);
const NOTHING: Sold = { counter: ZERO, bulk: ZERO, returned: ZERO, amount: ZERO };
const plus = (a: Sold, b: Sold): Sold => ({ counter: a.counter.plus(b.counter), bulk: a.bulk.plus(b.bulk), returned: a.returned.plus(b.returned), amount: a.amount.plus(b.amount) });
export const soldOf = (row: Sold): Decimal => row.counter.plus(row.bulk);
export const netOf = (row: Sold): Decimal => soldOf(row).minus(row.returned);
export const totalSold = (rows: readonly Sold[]): Sold => rows.reduce<Sold>(plus, NOTHING);

/** Which day, month or fiscal year a day belongs to. A fiscal year is named by the calendar year it starts in. */
export function cutOf(date: string, by: Cut, yearStart: string): string {
  if (by === "daily") return date;
  if (by === "monthly") return date.slice(0, 7);
  const year = Number(date.slice(0, 4));
  return String(date.slice(5) >= yearStart.slice(5) ? year : year - 1).padStart(4, "0");
}

/** The day, month or year after this one. */
function nextCut(key: string, by: Cut): string {
  if (by === "daily") return shiftDays(key, 1);
  if (by === "monthly") return shiftMonths(key, 1);
  return String(Number(key) + 1).padStart(4, "0");
}

export function cutLabel(key: string, by: Cut, yearStart: string): string {
  if (by === "daily") return formatIsoDate(key);
  if (by === "monthly") return monthLabel(key);
  return yearStart.slice(5) === "01-01" ? key : `${key}-${pad((Number(key) + 1) % 100)}`;
}

/** A label short enough to stand under a bar: "05-11", "Nov 26", "2026-27". */
export function shortCutLabel(key: string, by: Cut, yearStart: string): string {
  if (by === "daily") return `${key.slice(8, 10)}-${key.slice(5, 7)}`;
  if (by === "monthly") return `${monthLabel(key).slice(0, 3)} ${key.slice(2, 4)}`;
  return cutLabel(key, by, yearStart);
}

/** The days added up into the periods they fall in, earliest first. Periods with nothing in them are not there. */
export function addUp(days: readonly DaySold[], by: Cut, yearStart: string): PeriodSold[] {
  const found = new Map<string, Sold>();
  for (const day of days) {
    const key = cutOf(day.date, by, yearStart);
    found.set(key, plus(found.get(key) ?? NOTHING, day));
  }
  return [...found].map(([key, sold]) => ({ key, ...sold })).sort((a, b) => (a.key < b.key ? -1 : 1));
}

// ── Who bought it ───────────────────────────────────────────────────────────────────────────────

/** One invoice the product was on, or one credit note that took some back (its figures are minus). */
export type SaleRow = { documentId: string; kind: "invoice" | "credit_note"; number: string; date: string; customer: string; counter: boolean; quantity: Decimal; amount: Decimal; salesperson: string };
/** What one customer bought in the period, less what they returned. */
export type BuyerRow = { customer: string; times: number; quantity: Decimal; amount: Decimal; last: string | null };

export type Product = { id: string; code: string; name: string; unit: string };
export type ProductSummary = {
  product: Product;
  filter: ProductFilter;
  yearStart: string;
  periods: PeriodSold[];
  /** At most as many as were asked for, newest sale or largest buyer first; `found` is how many there are. */
  buyers: { view: "sales"; rows: SaleRow[]; found: number } | { view: "customers"; rows: BuyerRow[]; found: number; times: number };
};

// ── The tables ──────────────────────────────────────────────────────────────────────────────────

/** Quantities are plain numbers in a file, so they can be added up there, and without idle zeros on the screen and on paper. */
export type TableFor = "page" | "file";
const quantity = (value: Decimal, to: TableFor): Cell => (to === "file" ? value : plainQuantity(value));
/** The money to the four decimals the books keep: a sale in another currency is turned into the company's own with more. */
const money = (value: Decimal) => value.toDecimalPlaces(4);
const period = (filter: SalesFilter) => `${formatIsoDate(filter.from)} to ${formatIsoDate(filter.to)}`;
const named = (product: Product) => `${product.code} ${product.name}`;
const COUNTED = "Amounts are before sales tax. The totals are the ones Sales by item shows for this product over the same dates.";

/** How much was sold: one row for each day, month or year with a sale or a return, newest first. */
export function periodsTable(summary: ProductSummary, to: TableFor): ReportTable {
  const { product, filter, periods, yearStart } = summary;
  const cells = (label: string, row: Sold): Cell[] => [label, quantity(soldOf(row), to), quantity(row.counter, to), quantity(row.bulk, to), quantity(row.returned, to), quantity(netOf(row), to), money(row.amount)];
  return {
    title: `${PRODUCT_SUMMARY}: ${named(product)}`,
    period: `${CUTS[filter.by].label}, ${period(filter)}`,
    columns: [
      { label: CUTS[filter.by].heading, numeric: false },
      { label: `Sold (${product.unit})`, numeric: true },
      { label: "Counter sale", numeric: true },
      { label: "Bulk order", numeric: true },
      { label: "Returned", numeric: true },
      { label: `Net (${product.unit})`, numeric: true },
      { label: "Net sales", numeric: true },
    ],
    rows: [...periods.toReversed().map((row): ReportRow => ({ kind: "line", depth: 0, cells: cells(cutLabel(row.key, filter.by, yearStart), row) })), { kind: "grand", depth: 0, cells: cells("Total", totalSold(periods)) }],
    notes: [
      COUNTED,
      `${{ daily: "Days", monthly: "Months", yearly: "Years" }[filter.by]} with nothing sold are left out.`,
      ...(filter.by === "yearly" && yearStart.slice(5) !== "01-01" ? [`A year is the company's fiscal year, from ${monthLabel(yearStart.slice(0, 7)).split(" ")[0]}.`] : []),
    ],
  };
}

const leftOut = (shown: number, found: number, what: string): string[] => (found > shown ? [`Showing the first ${shown} of ${found} ${what}. The total is for all of them. Choose a shorter period, or download the file, to see the rest.`] : []);

/** Who bought it: each sale, newest first, or each customer, largest first. */
export function buyersTable(summary: ProductSummary, to: TableFor): ReportTable {
  const { product, filter, periods, buyers } = summary;
  const total = totalSold(periods);
  const head = { title: `Who bought ${named(product)}`, period: period(filter) };
  if (buyers.view === "customers") {
    return {
      ...head,
      columns: [
        { label: "Customer", numeric: false },
        { label: "Times bought", numeric: true },
        { label: `Quantity (${product.unit})`, numeric: true },
        { label: "Amount", numeric: true },
        { label: "Last bought", numeric: true },
      ],
      rows: [
        ...buyers.rows.map((row): ReportRow => ({ kind: "line", depth: 0, cells: [row.customer, String(row.times), quantity(row.quantity, to), money(row.amount), row.last === null ? null : formatIsoDate(row.last)] })),
        { kind: "grand", depth: 0, cells: ["Total", String(buyers.times), quantity(netOf(total), to), money(total.amount), null] },
      ],
      notes: [...leftOut(buyers.rows.length, buyers.found, "customers"), "Quantities and amounts are less what was returned. A walk-in buyer is known only by the name typed at the counter, so two people of one name are counted together."],
    };
  }
  return {
    ...head,
    columns: [
      { label: "Date", numeric: false },
      { label: "Invoice", numeric: false },
      { label: "Customer", numeric: false },
      { label: "Kind", numeric: false },
      { label: `Quantity (${product.unit})`, numeric: true },
      { label: "Rate", numeric: true },
      { label: "Amount", numeric: true },
      { label: "Salesperson", numeric: false },
    ],
    rows: [
      ...buyers.rows.map(
        (row): ReportRow => ({
          kind: "line",
          depth: 0,
          cells: [formatIsoDate(row.date), row.number, row.customer, saleKind(row), quantity(row.quantity, to), row.quantity.isZero() ? null : money(row.amount.div(row.quantity)), money(row.amount), row.salesperson],
        }),
      ),
      { kind: "grand", depth: 0, cells: ["Total", null, null, null, quantity(netOf(total), to), null, money(total.amount), null] },
    ],
    notes: [...leftOut(buyers.rows.length, buyers.found, "sales and returns"), `The rate is the amount for one ${product.unit}, after discount and before sales tax. A return is a credit note, shown as minus.`],
  };
}

const saleKind = (row: Pick<SaleRow, "kind" | "counter">): string => {
  const how = row.counter ? "Counter sale" : "Bulk order";
  return row.kind === "invoice" ? how : `Return (${how.toLowerCase()})`;
};

// ── All products ────────────────────────────────────────────────────────────────────────────────

export type ProductRow = Product & { today: Decimal; month: Decimal; year: Decimal };

/** Every product with what was sold of it, less returns, today, this month and this fiscal year. */
export function productsTable(rows: readonly ProductRow[], more: boolean, dates: { yearStart: string; today: string }, to: TableFor): ReportTable {
  return {
    title: PRODUCT_SUMMARY,
    period: `As at ${formatIsoDate(dates.today)}. This year is from ${formatIsoDate(dates.yearStart)}.`,
    columns: [
      { label: SORTS.code, numeric: false },
      { label: SORTS.name, numeric: false },
      { label: "Unit", numeric: false },
      { label: SORTS.today, numeric: true },
      { label: SORTS.month, numeric: true },
      { label: SORTS.year, numeric: true },
    ],
    rows: rows.map((row): ReportRow => ({ kind: "line", depth: 0, cells: [row.code, row.name, row.unit, quantity(row.today, to), quantity(row.month, to), quantity(row.year, to)] })),
    notes: [...(more ? [`Showing the first ${rows.length}. Find a product by its code or name above, or download the file, to see the rest.`] : []), "Quantities are what was sold less what was returned, in each product's own unit."],
  };
}

// ── The chart ───────────────────────────────────────────────────────────────────────────────────

/** More bars than this cannot be read, and the table below says the same. */
export const MOST_BARS = 400;

export type Bar = { key: string; label: string; short: string; net: Decimal };

/** One bar for every day, month or year of the period, those with nothing sold included; null when there would be too many. */
export function barsOf({ filter, periods, yearStart }: Pick<ProductSummary, "filter" | "periods" | "yearStart">): Bar[] | null {
  const known = new Map(periods.map((row) => [row.key, netOf(row)]));
  const last = cutOf(filter.to, filter.by, yearStart);
  const bars: Bar[] = [];
  for (let key = cutOf(filter.from, filter.by, yearStart); key <= last; key = nextCut(key, filter.by)) {
    if (bars.length === MOST_BARS) return null;
    bars.push({ key, label: cutLabel(key, filter.by, yearStart), short: shortCutLabel(key, filter.by, yearStart), net: known.get(key) ?? ZERO });
  }
  return bars;
}

/** Round figures for the chart's scale, from the lowest to the highest, always with zero among them. */
export function chartTicks(values: readonly Decimal[]): Decimal[] {
  const high = Decimal.max(ZERO, ...values);
  const low = Decimal.min(ZERO, ...values);
  const range = high.minus(low);
  if (range.isZero()) return [ZERO, new Decimal(1)];
  const rough = range.div(4);
  const size = new Decimal(10).pow(rough.log(10).floor());
  const step = [1, 2, 2.5, 5, 10].map((times) => size.times(times)).find((candidate) => candidate.gte(rough)) ?? size.times(10);
  const ticks: Decimal[] = [];
  for (let at = low.div(step).floor(); at.lte(high.div(step).ceil()); at = at.plus(1)) ticks.push(at.times(step));
  return ticks;
}
