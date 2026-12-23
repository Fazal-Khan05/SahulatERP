import Decimal from "decimal.js";
import { formatAmount } from "@/lib/money";
import { formatIsoDate, isIsoDate } from "@/modules/currencies/rules";
import { fiscalYearLabel, monthlyPeriods } from "@/modules/numbering/rules";
import { STAGE_LABELS, isReceiptMethod, type ChequeStage, type ReceiptMethod } from "@/modules/receipts/rules";
import type { ReportRow, ReportTable } from "@/modules/reports/rules";
import { monthLabel } from "@/modules/sales-reports/rules";

// Pure rules for the payments received report. No I/O.
//
// What counts as received is what commission already counts as money in
// (app.commission_money_in, drizzle/0027_commission_ledger.sql): a posted receipt in cash or
// into the bank, and a cheque once it has cleared. A cheque in hand or at the bank is shown in a
// column of its own and is in no total. A draft, a bounced cheque and a cancelled receipt are not
// money received. Money paid back to customers is stated under the total, never taken off it.

/** The report, one row per day, month or fiscal year, or one per customer. */
export const VIEWS = {
  day: { label: "Daily", heading: "Day" },
  month: { label: "Monthly", heading: "Month" },
  year: { label: "Yearly", heading: "Year" },
  customer: { label: "By customer", heading: "Customer" },
} as const;
export type View = keyof typeof VIEWS;
export const isView = (value: unknown): value is View => typeof value === "string" && Object.hasOwn(VIEWS, value);

export const REPORT_TITLE = "Payments received";
export const REPORT_ABOUT = "What customers paid by day, month or year, and by customer. Cheques not yet cleared are shown on their own.";

/** The rule, in the one line every copy of the report carries. */
export const COUNTING_RULE =
  "Received means cash, money into the bank, and cheques that have cleared, by the date of the receipt. Cheques not cleared yet are shown on their own. Bounced cheques and cancelled receipts are not counted.";

/** What was asked for. `open` is the row that was opened: a day, a month, the first day of a fiscal year, or a customer. */
export type ReceivedFilter = { view: View; from: string; to: string; branchId: string | null; method: ReceiptMethod | null; search: string; open: string | null };

export type PeriodDefaults = { today: string; yearStart: string; firstYear: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (value: unknown) => (Array.isArray(value) ? value[0] : value);
const uuid = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null);

/** The key of an opened row, when it is one this view can have. */
function readOpen(view: View, value: unknown): string | null {
  if (view === "customer") return uuid(value);
  if (typeof value !== "string") return null;
  if (view === "month") return isIsoDate(`${value}-01`) ? value : null;
  return isIsoDate(value) && (view === "day" || value.endsWith("-01")) ? value : null;
}

/**
 * The filter from the address. With no dates: this month so far by day and by customer, this
 * fiscal year so far by month, and every year by year.
 */
export function readReceivedFilter(raw: Record<string, unknown>, defaults: PeriodDefaults): ReceivedFilter {
  const asked = one(raw.view);
  const view = isView(asked) ? asked : "day";
  const start = view === "month" ? defaults.yearStart : view === "year" ? defaults.firstYear : `${defaults.today.slice(0, 7)}-01`;
  const to = isIsoDate(one(raw.to)) ? (one(raw.to) as string) : defaults.today;
  let from = isIsoDate(one(raw.from)) ? (one(raw.from) as string) : start;
  if (from > to) from = to;
  const method = one(raw.method);
  const search = one(raw.q);
  const filter: ReceivedFilter = {
    view,
    from,
    to,
    branchId: uuid(one(raw.branch)),
    method: isReceiptMethod(method) ? method : null,
    search: typeof search === "string" ? search.replace(/\p{Cc}/gu, " ").trim().slice(0, 80) : "",
    open: readOpen(view, one(raw.open)),
  };
  // A row the table does not have: a year that begins in no fiscal year, or days outside the period.
  const { from: first, to: last } = openedPeriod(filter);
  const missing = first > last || (view === "year" && filter.open !== null && filter.open !== fiscalYearOf(filter.open, defaults.yearStart));
  return missing ? { ...filter, open: null } : filter;
}

/** The filter as an address; `changes` replaces parts of it, and null leaves a part out. */
export function receivedQuery(filter: ReceivedFilter, changes: Record<string, string | null> = {}): string {
  const parts: Record<string, string | null> = { view: filter.view, from: filter.from, to: filter.to, branch: filter.branchId, method: filter.method, q: filter.search || null, open: filter.open, ...changes };
  return new URLSearchParams(Object.entries(parts).filter((part): part is [string, string] => part[1] !== null)).toString();
}

// ── days, months and fiscal years ───────────────────────────────────────────────────────────────

/** The first day of the fiscal year a day (or a month, "2026-11") falls in, for years that begin in the month `yearStart` does. */
export function fiscalYearOf(date: string, yearStart: string): string {
  const month = yearStart.slice(5, 7);
  const year = Number(date.slice(0, 4)) - (date.slice(5, 7) < month ? 1 : 0);
  return `${year}-${month}-01`;
}

/** The days an opened row stands for, within the period asked for. The customer's row stands for all of it. */
export function openedPeriod(filter: ReceivedFilter): { from: string; to: string } {
  const { view, open, from, to } = filter;
  if (open === null || view === "customer") return { from, to };
  let first = open;
  let last = open;
  if (view === "month") {
    first = `${open}-01`;
    last = monthlyPeriods(first)[0].endsOn;
  } else if (view === "year") last = monthlyPeriods(open)[11].endsOn;
  return { from: first > from ? first : from, to: last < to ? last : to };
}

const periodLabel = (view: Exclude<View, "customer">, key: string) => (view === "day" ? formatIsoDate(key) : view === "month" ? monthLabel(key) : fiscalYearLabel(key));

// ── the rows ────────────────────────────────────────────────────────────────────────────────────

/** What was received, added up: how many payments counted, how much by method, and the cheques still to clear. */
export type Sums = { payments: number; cash: Decimal; bank: Decimal; cleared: Decimal; waitingCount: number; waiting: Decimal };
const ZERO = new Decimal(0);
export const NO_SUMS: Sums = { payments: 0, cash: ZERO, bank: ZERO, cleared: ZERO, waitingCount: 0, waiting: ZERO };

export const received = (sums: Sums): Decimal => sums.cash.plus(sums.bank).plus(sums.cleared);
export const addSums = (rows: readonly Sums[]): Sums =>
  rows.reduce(
    (a, b) => ({ payments: a.payments + b.payments, cash: a.cash.plus(b.cash), bank: a.bank.plus(b.bank), cleared: a.cleared.plus(b.cleared), waitingCount: a.waitingCount + b.waitingCount, waiting: a.waiting.plus(b.waiting) }),
    NO_SUMS,
  );

/** One day's or one month's payments; `key` is "2026-11-05" or "2026-11". */
export type PeriodSums = Sums & { key: string };

/** Months added up into fiscal years. */
export function byFiscalYear(months: readonly PeriodSums[], yearStart: string): PeriodSums[] {
  const years = new Map<string, Sums[]>();
  for (const month of months) {
    const key = fiscalYearOf(month.key, yearStart);
    years.set(key, [...(years.get(key) ?? []), month]);
  }
  return [...years].map(([key, rows]) => ({ key, ...addSums(rows) }));
}

export type CustomerSums = Sums & { customerId: string; code: string | null; name: string; lastPaid: string | null };

export type PaymentRow = {
  id: string;
  date: string;
  number: string;
  customer: string;
  method: ReceiptMethod;
  stage: ChequeStage | null;
  chequeNumber: string | null;
  chequeBank: string | null;
  reference: string | null;
  amount: Decimal;
};

/** Whether a posted receipt is money received, or a cheque still to clear. */
export const isReceived = (row: Pick<PaymentRow, "method" | "stage">): boolean => row.method !== "cheque" || row.stage === "cleared";

/** What the reader is told beside the figures. `refunded` is null when it is not shown: `refundsHidden` says why. */
export type Context = {
  /** The base currency; null when it is not known. */
  currency: string | null;
  /** The branch asked for, or the branches of a member limited to some; null for the whole company. */
  branch: string | null;
  /** Receipts in the period that were cancelled or whose cheque bounced. */
  takenBack: { count: number; amount: Decimal };
  refunded: Decimal | null;
  refundsHidden: "role" | "branch" | null;
};

/** A report with, for each of its rows, where its link leads: a row to open, or a receipt. */
export type LinkedTable = { table: ReportTable; column: number; keys: (string | null)[]; sums: Sums };

const some = (value: Decimal) => (value.isZero() ? null : value);

const METHOD_WORDS: Record<ReceiptMethod, string> = { cash: "cash only", bank: "bank only", cheque: "cheques only" };

function describe(filter: ReceivedFilter, period: { from: string; to: string }, context: Context, withSearch = true): string {
  return [
    `${formatIsoDate(period.from)} to ${formatIsoDate(period.to)}`,
    context.branch,
    filter.method === null ? null : METHOD_WORDS[filter.method],
    withSearch && filter.search !== "" ? `customers matching "${filter.search}"` : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
}

function notes(context: Context, filter: ReceivedFilter): string[] {
  const { takenBack } = context;
  return [
    COUNTING_RULE,
    ...(takenBack.count > 0 ? [`Not counted in this period: ${takenBack.count} ${takenBack.count === 1 ? "receipt that was" : "receipts that were"} cancelled or whose cheque bounced, for ${formatAmount(takenBack.amount)}.`] : []),
    `Amounts are what the customer paid, before any charge the bank kept. Every receipt is recorded in the currency of the books${context.currency ? ` (${context.currency})` : ""}, so nothing here is converted.`,
    context.refundsHidden === "branch"
      ? "Money paid back to customers is not taken off. It is kept for the whole company, so it is not shown for one branch."
      : context.refundsHidden === "role"
        ? "Money paid back to customers, if any, is not taken off and is not shown to you."
        : `Money paid back to customers is never taken off the total. If there was any in the period, ${filter.method === null ? "" : "in cash or from the bank, "}it is shown under it.`,
    ...(context.branch !== null ? ["A receipt that names no branch is counted only for the whole company."] : []),
  ];
}

/** Money paid back, under the total, when there was some and the reader may see it. */
const refundRow = (context: Context, cells: (label: string, amount: Decimal) => ReportRow["cells"]): ReportRow[] =>
  context.refunded === null || context.refunded.isZero() ? [] : [{ kind: "total", depth: 0, cells: cells("Paid back to customers (not taken off)", context.refunded) }];

/** One row per day, month or fiscal year, the newest first, with the total. */
export function periodTable(rows: readonly PeriodSums[], filter: ReceivedFilter, context: Context): LinkedTable {
  const view = filter.view as Exclude<View, "customer">;
  // A day with nothing but bounced or cancelled receipts is a day with nothing received.
  const shown = rows.filter((row) => row.payments > 0 || row.waitingCount > 0).sort((a, b) => b.key.localeCompare(a.key));
  const total = addSums(shown);
  const cells = (label: string, sums: Sums) => [label, String(sums.payments), some(sums.cash), some(sums.bank), some(sums.cleared), received(sums), some(sums.waiting)];
  const table: ReportTable = {
    title: `${REPORT_TITLE}, ${VIEWS[view].label.toLowerCase()}`,
    period: describe(filter, filter, context),
    columns: [
      { label: VIEWS[view].heading, numeric: false },
      { label: "Payments", numeric: true },
      { label: "Cash", numeric: true },
      { label: "Bank", numeric: true },
      { label: "Cleared cheques", numeric: true },
      { label: "Total received", numeric: true },
      { label: "Cheques not cleared", numeric: true },
    ],
    rows: [
      ...shown.map((row): ReportRow => ({ kind: "line", depth: 0, cells: cells(periodLabel(view, row.key), row) })),
      { kind: "grand", depth: 0, cells: cells("Total", total) },
      ...refundRow(context, (label, amount) => [label, null, null, null, null, amount, null]),
    ],
    notes: notes(context, filter),
  };
  return { table, column: 0, keys: table.rows.map((_, at) => shown[at]?.key ?? null), sums: total };
}

/** One row per customer, the largest total first, with the total: of every customer, though a screen may list only the largest `limit`. */
export function customerTable(rows: readonly CustomerSums[], filter: ReceivedFilter, context: Context, limit: number | null = null): LinkedTable {
  const all = rows
    .filter((row) => row.payments > 0 || row.waitingCount > 0)
    .sort((a, b) => received(b).comparedTo(received(a)) || b.waiting.comparedTo(a.waiting) || a.name.localeCompare(b.name));
  const shown = limit === null ? all : all.slice(0, limit);
  const total = addSums(all);
  const table: ReportTable = {
    title: `${REPORT_TITLE} by customer`,
    period: describe(filter, filter, context),
    columns: [
      { label: "Code", numeric: false },
      { label: "Customer", numeric: false },
      { label: "Payments", numeric: true },
      { label: "Total received", numeric: true },
      { label: "Last payment", numeric: false },
      { label: "Cheques not cleared", numeric: true },
    ],
    rows: [
      ...shown.map((row): ReportRow => ({ kind: "line", depth: 0, cells: [row.code, row.name, String(row.payments), received(row), row.lastPaid === null ? null : formatIsoDate(row.lastPaid), some(row.waiting)] })),
      { kind: "grand", depth: 0, cells: ["Total", null, String(total.payments), received(total), null, some(total.waiting)] },
      ...refundRow(context, (label, amount) => [null, label, null, amount, null, null]),
    ],
    notes: [...(shown.length < all.length ? [`The largest ${shown.length} of ${all.length} customers are listed. The totals are of all of them. Search for a customer, or download the file, to see the rest.`] : []), ...notes(context, filter)],
  };
  return { table, column: 1, keys: table.rows.map((_, at) => shown[at]?.customerId ?? null), sums: total };
}

const how = (row: PaymentRow) => (row.method === "cash" ? "Cash" : row.method === "bank" ? "Bank" : `Cheque, ${STAGE_LABELS[row.stage ?? "received"].toLowerCase()}`);
const reference = (row: PaymentRow) => [row.chequeNumber, row.chequeBank, row.reference].filter((part) => part !== null && part !== "").join(", ");

/**
 * The payments behind an opened row, the newest first. `sums` is of every one of them, and
 * `rows` may stop short of that on a screen: the table then says so.
 */
export function paymentsTable(rows: readonly PaymentRow[], sums: Sums, filter: ReceivedFilter, customer: string | null, context: Context): LinkedTable {
  const ofCustomer = filter.view === "customer";
  const all = sums.payments + sums.waitingCount;
  const about = ofCustomer ? `from ${customer ?? "a customer"}` : filter.view === "day" ? `on ${periodLabel("day", filter.open ?? filter.from)}` : `in ${periodLabel(filter.view as "month" | "year", filter.open ?? filter.from)}`;
  const name = <T,>(value: T) => (ofCustomer ? [] : [value]);
  const table: ReportTable = {
    title: `${REPORT_TITLE} ${about}`,
    period: describe(filter, openedPeriod(filter), context, !ofCustomer),
    columns: [
      { label: "Date", numeric: false },
      { label: "Receipt", numeric: false },
      ...name({ label: "Customer", numeric: false }),
      { label: "Method", numeric: false },
      { label: "Reference", numeric: false },
      { label: "Received", numeric: true },
      { label: "Cheque not cleared", numeric: true },
    ],
    rows: [
      ...rows.map((row): ReportRow => ({ kind: "line", depth: 0, cells: [formatIsoDate(row.date), row.number, ...name(row.customer), how(row), reference(row), ...(isReceived(row) ? [row.amount, null] : [null, row.amount])] })),
      { kind: "grand", depth: 0, cells: ["Total", sums.payments === 0 ? null : `${sums.payments} received`, ...name(null), null, null, received(sums), some(sums.waiting)] },
      ...refundRow(context, (label, amount) => [label, null, ...name(null), null, null, amount, null]),
    ],
    notes: [...(rows.length < all ? [`The newest ${rows.length} of ${all} payments are listed. The totals are of all of them. Choose a shorter period to list the rest.`] : []), ...notes(context, filter)],
  };
  return { table, column: 1, keys: table.rows.map((_, at) => rows[at]?.id ?? null), sums };
}
