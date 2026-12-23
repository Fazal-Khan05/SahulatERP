import Decimal from "decimal.js";
import { formatAmount } from "@/lib/money";
import { formatIsoDate, isIsoDate } from "@/modules/currencies/rules";
import type { Cell, ReportRow, ReportTable } from "@/modules/reports/rules";
import { monthLabel } from "@/modules/sales-reports/rules";
import { daysBetween } from "./rules";

// Pure rules for the balance summary: who owes the company money on a day, how that total moved,
// and what falls due when. No I/O.
//
// What a customer owes is read from the books, as their statement reads it: Trade receivables less
// what the company holds of theirs in Advances from customers. What is due is read from the
// invoices, as Aged receivables reads it. The two meet: the unpaid invoices, less what was paid
// ahead, are what customers owe, and each part says so in a line of its own.

const ZERO = new Decimal(0);
const sum = (values: readonly Decimal[]) => values.reduce((total, value) => total.plus(value), ZERO);
const blankIfZero = (value: Decimal): Cell => (value.isZero() ? null : value);
const many = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;

// ── What was asked for ──────────────────────────────────────────────────────────────────────────

export const BALANCE_VIEWS = {
  owing: { tab: "Who owes you", title: "Balance summary: who owes you" },
  change: { tab: "How it changed", title: "Balance summary: how it changed" },
  due: { tab: "What is due", title: "Balance summary: what is due" },
} as const;
export type BalanceView = keyof typeof BALANCE_VIEWS;
export type Step = "day" | "month";

/** In the city and the salesperson filters: the customers with none. No city and no member has this name. */
export const NONE = "-";
/** The invoices already late, among the days and months a due date can be opened by. */
export const LATE = "overdue";

export type BalanceFilter = {
  view: BalanceView;
  /** The day the first and the third part are as at. */
  on: string;
  /** The period of the second part. */
  from: string;
  to: string;
  /** The period asked for was longer than the page shows, and was cut to its last part. */
  shortened: boolean;
  by: Step;
  city: string | null;
  /** A member's id, NONE, or null for everyone. */
  personId: string | null;
  branchId: string | null;
  /** The day, month or LATE whose invoices are opened in the third part. */
  open: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The most rows the second part goes back: a leap year of days, or ten years of months. */
const MOST = { day: 366, month: 120 } as const;

/** A day, so many days after another. */
export function addDays(date: string, days: number): string {
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + days)).toISOString().slice(0, 10);
}
/** The first day of the month so many months after the month of a day. */
export function monthStart(date: string, months = 0): string {
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1 + months, 1)).toISOString().slice(0, 10);
}

/**
 * What the address asks for. With nothing: who owes what today. The second part shows this month
 * day by day, or the last twelve months. A day that has not come yet is taken as today, and a
 * period the wrong way round is turned round.
 */
export function readBalanceFilter(raw: Record<string, unknown>, today: string): BalanceFilter {
  const one = (key: string) => {
    const value = raw[key];
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === "string" ? first.trim() : "";
  };
  // A year before 1900 is a slip of the hand, and nothing here is that old.
  const day = (key: string, otherwise: string) => (isIsoDate(one(key)) && one(key) >= "1900-01-01" ? (one(key) > today ? today : one(key)) : otherwise);
  const view = Object.hasOwn(BALANCE_VIEWS, one("view")) ? (one("view") as BalanceView) : "owing";
  const by: Step = one("by") === "month" ? "month" : "day";
  // The wrong way round is turned round.
  const [begins, ends] = [day("from", ""), day("to", today)];
  const to = begins > ends ? begins : ends;
  const asked = begins > ends ? ends : begins || (by === "month" ? monthStart(to, -11) : monthStart(to));
  const earliest = by === "month" ? monthStart(to, 1 - MOST.month) : addDays(to, 1 - MOST.day);
  const from = asked < earliest ? earliest : asked;
  const person = one("person");
  const branch = one("branch");
  const open = one("open");
  return {
    view,
    on: day("on", today),
    from,
    to,
    shortened: asked < earliest,
    by,
    city: one("city").slice(0, 60) || null,
    personId: person === NONE ? NONE : UUID.test(person) ? person.toLowerCase() : null,
    branchId: UUID.test(branch) ? branch.toLowerCase() : null,
    open: view === "due" && (open === LATE || (by === "month" ? /^\d{4}-(0[1-9]|1[0-2])$/.test(open) : isIsoDate(open))) ? open : null,
  };
}

/** The address of a filter, with some of it changed; null takes a part away. */
export function balanceQuery(filter: BalanceFilter, change: Record<string, string | null> = {}): string {
  const parts: Record<string, string | null> = {
    view: filter.view,
    ...(filter.view === "change" ? { from: filter.from, to: filter.to } : { on: filter.on }),
    ...(filter.view === "owing" ? {} : { by: filter.by }),
    city: filter.city,
    person: filter.personId,
    branch: filter.branchId,
    open: filter.open,
    ...change,
  };
  return new URLSearchParams(Object.entries(parts).filter((part): part is [string, string] => part[1] !== null)).toString();
}

/** Whether only some customers are counted. (A branch counts every customer, and only that branch's entries.) */
export const picksCustomers = (filter: BalanceFilter): boolean => filter.city !== null || filter.personId !== null;

/** What the totals are limited to, in words: null when they are the whole company's. */
export function filterWords(filter: BalanceFilter, names: { person: string | null; branch: string | null; ownBranches: boolean }): string | null {
  const parts = [
    ...(filter.city === null ? [] : [filter.city === NONE ? "customers with no city" : `customers in ${filter.city}`]),
    ...(filter.personId === null ? [] : [filter.personId === NONE ? "customers with no salesperson" : `customers of ${names.person ?? "someone not in the sales team"}`]),
    ...(filter.branchId !== null ? [`the branch ${names.branch ?? "chosen"}`] : names.ownBranches ? ["your branches"] : []),
  ];
  return parts.length === 0 ? null : `Totals are only for ${parts.join(", ")}`;
}

// ── The report, for the screen, the printer and the file alike ──────────────────────────────────

/** What a row leads to on the screen: the customer's statement, an invoice, or the invoices due on a day. */
export type RowLink = { to: "customer" | "invoice" | "due"; id: string };
/** A table with, for each of its rows, what the row leads to. */
export type LinkedTable = { table: ReportTable; links: (RowLink | null)[] };
type Row = ReportRow & { link?: RowLink };

function linked(table: Omit<ReportTable, "rows">, rows: readonly Row[]): LinkedTable {
  return { table: { ...table, rows: rows.map(({ kind, depth, cells }) => ({ kind, depth, cells })) }, links: rows.map((row) => row.link ?? null) };
}

/** What the two accounts kept customer by customer hold in the books on a day: debits less credits in the first, credits less debits in the second. */
export type CustomerBooks = { receivable: Decimal; advances: Decimal };

const BRANCH_NOTE =
  "A branch's figures are its own invoices, less what has been paid or credited against them, wherever that was entered. The opening balances and money paid ahead belong to the whole company, so they are not counted here.";
const DISAGREE = "do not agree. Please report it: something was entered in the books in a way this report does not know.";

/** One customer, on a day. */
export type CustomerBalance = {
  customerId: string;
  code: string | null;
  name: string;
  phone: string | null;
  city: string | null;
  /** Who made the latest sale to them; null when that is nobody in the sales team today. */
  person: { id: string; name: string } | null;
  receivable: Decimal;
  advances: Decimal;
  /** What is still to pay on their invoices, and how much of that is past its due date. */
  unpaid: Decimal;
  late: Decimal;
  paidOn: string | null;
  paid: Decimal | null;
};

/** What a customer owes, less what they paid ahead. Below nothing, the company holds money of theirs. */
export const balanceOf = (row: Pick<CustomerBalance, "receivable" | "advances">): Decimal => row.receivable.minus(row.advances);

/**
 * The part of a customer's balance that is past its due date. Money they paid ahead and that has not
 * been set against an invoice counts against the oldest invoices first, so this is never more than
 * the balance, and a customer in credit is never overdue.
 */
export function overduePart(row: Pick<CustomerBalance, "receivable" | "advances" | "unpaid" | "late">): Decimal {
  const paidAhead = Decimal.max(row.unpaid.minus(balanceOf(row)), 0);
  return Decimal.max(row.late.minus(paidAhead), 0);
}

/** The customers of a city and a salesperson, as the filter has them. */
export function pickCustomers<T extends Pick<CustomerBalance, "city" | "person">>(rows: readonly T[], filter: Pick<BalanceFilter, "city" | "personId">): T[] {
  const city = filter.city?.toLowerCase() ?? null;
  return rows.filter(
    (row) => (city === null || (city === NONE ? row.city === null : row.city?.toLowerCase() === city)) && (filter.personId === null || (filter.personId === NONE ? row.person === null : row.person?.id === filter.personId)),
  );
}

// ── Who owes you ────────────────────────────────────────────────────────────────────────────────

export type OwingTotals = { owed: Decimal; owing: number; overdue: Decimal; overdueCustomers: number; credit: Decimal; inCredit: number; net: Decimal };

export function owingTotals(rows: readonly CustomerBalance[]): OwingTotals {
  const owing = rows.filter((row) => balanceOf(row).gt(0));
  const ahead = rows.filter((row) => balanceOf(row).lt(0));
  const owed = sum(owing.map(balanceOf));
  const credit = sum(ahead.map(balanceOf)).abs();
  return { owed, owing: owing.length, overdue: sum(owing.map(overduePart)), overdueCustomers: owing.filter((row) => overduePart(row).gt(0)).length, credit, inCredit: ahead.length, net: owed.minus(credit) };
}

/** `datedAhead`: posted invoices dated after today, which are owed from their own date and so are in no figure yet. */
type Told = { words: string | null; branch: boolean; books: CustomerBooks | null; datedAhead: { invoices: number; amount: Decimal } | null };
const aheadNote = (ahead: Told["datedAhead"]): string[] =>
  ahead === null ? [] : [`Not counted yet: ${many(ahead.invoices, "invoice", "invoices")} dated after today, for ${formatAmount(ahead.amount)}. Each is counted from its own date. "Aged receivables" and "Overdue customers" count unpaid ones already.`];
const withWords = (period: string, words: string | null) => (words === null ? period : `${period}. ${words}.`);

/**
 * Every customer who owes anything, largest first, under their total; then, apart, those the
 * company holds money of; then the one less the other, beside the books. `withPerson` is false for
 * a reader who does not see the sales team.
 */
export function owingTable(rows: readonly CustomerBalance[], on: string, told: Told & { withPerson: boolean }): LinkedTable {
  const totals = owingTotals(rows);
  const cells = (code: string, name: string, details: [string, string, string], balance: Cell, overdue: Cell, paidOn: string | null, paid: Cell): Cell[] => [code, name, details[0], details[1], ...(told.withPerson ? [details[2]] : []), balance, overdue, paidOn, paid];
  const total = (kind: "grand" | "total", label: string, balance: Decimal, overdue: Decimal | null): Row => ({ kind, depth: 0, cells: cells("", label, ["", "", ""], balance, overdue, null, null) });
  const line = (row: CustomerBalance, balance: Decimal, overdue: Decimal | null): Row => ({
    kind: "line",
    depth: 0,
    cells: cells(row.code ?? "", row.name, [row.phone ?? "", row.city ?? "", row.person?.name ?? ""], balance, overdue === null ? null : blankIfZero(overdue), row.paidOn === null ? null : formatIsoDate(row.paidOn), row.paid),
    link: { to: "customer", id: row.customerId },
  });
  const largestFirst = (a: CustomerBalance, b: CustomerBalance) => balanceOf(b).abs().comparedTo(balanceOf(a).abs()) || a.name.localeCompare(b.name);
  const owing = rows.filter((row) => balanceOf(row).gt(0)).sort(largestFirst);
  const ahead = rows.filter((row) => balanceOf(row).lt(0)).sort(largestFirst);
  const inBooks = told.books === null ? null : told.books.receivable.minus(told.books.advances);
  const late = sum(rows.map((row) => row.late));
  return linked(
    {
      title: BALANCE_VIEWS.owing.title,
      period: withWords(`As at the end of ${formatIsoDate(on)}`, told.words),
      columns: [
        { label: "Code", numeric: false },
        { label: "Customer", numeric: false },
        { label: "Phone", numeric: false },
        { label: "City", numeric: false },
        ...(told.withPerson ? [{ label: "Salesperson", numeric: false }] : []),
        { label: "Balance", numeric: true },
        { label: "Overdue part", numeric: true },
        { label: "Last payment", numeric: false },
        { label: "Amount paid", numeric: true },
      ],
      notes: [
        `A balance is what the customer owes on their invoices${told.branch ? "" : ", less any money they paid ahead: the same as on their statement"}. A cheque counts as paid from the day it is received; if it bounces, the money is owed again from that day.`,
        ...(told.withPerson ? ["A customer's salesperson is the one on their latest invoice, if that person is in the sales team today."] : []),
        // Only where it makes a difference, and by how much.
        ...(late.gt(totals.overdue) ? [`Invoices past their due date come to ${formatAmount(late)}, as "What is due" shows. ${formatAmount(late.minus(totals.overdue))} of that is covered by other money the same customers have paid, so it is not counted as overdue here.`] : []),
        ...(told.branch ? [BRANCH_NOTE] : []),
        ...aheadNote(told.datedAhead),
        ...(inBooks !== null && !totals.net.eq(inBooks) ? [`These balances and the books ${DISAGREE}`] : []),
      ],
    },
    [
      total("grand", `Total owed by ${many(totals.owing, "customer", "customers")}`, totals.owed, totals.overdue),
      ...owing.map((row) => line(row, balanceOf(row), overduePart(row))),
      ...(ahead.length === 0 ? [] : [total("grand", `In credit: ${many(totals.inCredit, "customer", "customers")} who paid ahead`, totals.credit, null), ...ahead.map((row) => line(row, balanceOf(row).abs(), null))]),
      total("grand", "Owed, less what is in credit", totals.net, null),
      ...(inBooks === null ? [] : [total("total", "In the books (Trade receivables less Advances from customers)", inBooks, null), total("total", "Difference", totals.net.minus(inBooks), null)]),
    ],
  );
}

// ── How it changed ──────────────────────────────────────────────────────────────────────────────

/** What one kind of entry added to what customers owe in a day or a month, as app.customer_balance_changes gives it. */
export type BalanceChange = { period: string; kind: string; amount: Decimal };

/** What is neither a sale nor money received, in the order it is listed. Any kind not named here is counted under "Other entries". */
export const CORRECTIONS: readonly [string, string][] = [
  ["credit_note", "Goods returned (credit notes)"],
  ["customer_refund", "Money paid back to customers"],
  ["bad_debt", "Written off as bad debts"],
  ["bounced", "Cheques that bounced"],
  ["receipt_cancelled", "Receipts cancelled"],
  ["opening_balance", "Opening balances"],
  ["manual_journal", "Journal entries"],
];

/** The days, or the first days of the months, of a period: every one, whether anything happened or not. */
export function stepsOf(from: string, to: string, by: Step): string[] {
  const steps: string[] = [];
  for (let at = by === "month" ? monthStart(from) : from; at <= to; at = by === "month" ? monthStart(at, 1) : addDays(at, 1)) steps.push(at);
  return steps;
}

/** A step in words: "05-11-2026", "November 2026", or "November 2026, from 05-11-2026" for part of a month. */
function stepLabel(step: string, by: Step, from: string, to: string | null): string {
  if (by === "day") return formatIsoDate(step);
  const parts = [...(from > step ? [`from ${formatIsoDate(from)}`] : []), ...(to !== null && to < addDays(monthStart(step, 1), -1) ? [`to ${formatIsoDate(to)}`] : [])];
  return [monthLabel(step.slice(0, 7)), ...parts].join(", ").replace(/, to /, parts.length === 2 ? " to " : ", to ");
}

export type ChangeRow = { step: string; start: Decimal; sales: Decimal; received: Decimal; other: Decimal; end: Decimal };

/** Each day or month: what was owed at its start, what changed it, and what was owed at its end, which is the next one's start. */
export function changeRows(before: Decimal, changes: readonly BalanceChange[], period: { from: string; to: string; by: Step }): ChangeRow[] {
  const byStep = new Map<string, { sales: Decimal; received: Decimal; other: Decimal }>();
  for (const change of changes) {
    const at = byStep.get(change.period) ?? { sales: ZERO, received: ZERO, other: ZERO };
    const column = change.kind === "sales_invoice" ? "sales" : change.kind === "receipt" ? "received" : "other";
    byStep.set(change.period, { ...at, [column]: at[column].plus(change.amount) });
  }
  let start = before;
  return stepsOf(period.from, period.to, period.by).map((step) => {
    const at = byStep.get(step) ?? { sales: ZERO, received: ZERO, other: ZERO };
    const row = { step, start, ...at, end: start.plus(at.sales).plus(at.received).plus(at.other) };
    start = row.end;
    return row;
  });
}

export function changeTable(before: Decimal, changes: readonly BalanceChange[], filter: Pick<BalanceFilter, "from" | "to" | "by" | "shortened">, told: Told): LinkedTable {
  const rows = changeRows(before, changes, filter);
  const end = rows.at(-1)?.end ?? before;
  const total = { sales: sum(rows.map((row) => row.sales)), received: sum(rows.map((row) => row.received)), other: sum(rows.map((row) => row.other)) };
  const known = new Set(CORRECTIONS.map(([kind]) => kind));
  const others = changes.filter((change) => change.kind !== "sales_invoice" && change.kind !== "receipt");
  const pieces = [...CORRECTIONS.map(([kind, label]) => ({ label, amount: sum(others.filter((change) => change.kind === kind).map((change) => change.amount)) })), { label: "Other entries", amount: sum(others.filter((change) => !known.has(change.kind)).map((change) => change.amount)) }].filter((piece) => !piece.amount.isZero());
  const inBooks = told.books === null ? null : told.books.receivable.minus(told.books.advances);
  const last = (kind: "grand" | "total", label: string, amount: Decimal): Row => ({ kind, depth: 0, cells: [label, null, null, null, null, amount] });
  return linked(
    {
      title: BALANCE_VIEWS.change.title,
      period: withWords(`${formatIsoDate(filter.from)} to ${formatIsoDate(filter.to)}, ${filter.by === "day" ? "day by day" : "month by month"}`, told.words),
      columns: [
        { label: filter.by === "day" ? "Day" : "Month", numeric: false },
        { label: "Owed at start", numeric: true },
        { label: "New sales", numeric: true },
        { label: "Received", numeric: true },
        { label: "Returns and corrections", numeric: true },
        { label: "Owed at end", numeric: true },
      ],
      notes: [
        "A minus takes off what customers owe, so each row adds up from left to right, and ends where the next one starts. What is owed here is after taking off what other customers paid ahead: \"Owed, less what is in credit\" in \"Who owes you\".",
        "New sales are the invoices posted, sales tax included. A sale at the counter, paid at once, is under New sales and under Received. A cheque is received on the day it is taken; one that bounces comes back under Returns and corrections on the day it bounced.",
        ...(filter.shortened ? [filter.by === "day" ? "Day by day goes back one year at most. Choose month by month for a longer period." : "Month by month goes back ten years at most."] : []),
        ...(told.branch ? [`${BRANCH_NOTE} Received is money set against these invoices, on the day it was set against them.`] : []),
        ...aheadNote(told.datedAhead),
        ...(inBooks !== null && !end.eq(inBooks) ? [`What is owed at the end and the books ${DISAGREE}`] : []),
      ],
    },
    [
      ...rows.map((row): Row => ({ kind: "line", depth: 0, cells: [stepLabel(row.step, filter.by, filter.from, filter.to), row.start, blankIfZero(row.sales), blankIfZero(row.received), blankIfZero(row.other), row.end] })),
      { kind: "grand", depth: 0, cells: ["The whole period", before, total.sales, total.received, total.other, end] },
      ...(inBooks === null ? [] : [last("total", "In the books (Trade receivables less Advances from customers)", inBooks), last("total", "Difference", end.minus(inBooks))]),
      ...(pieces.length === 0
        ? []
        : [
            { kind: "heading", depth: 0, cells: ["What returns and corrections were", null, null, null, null, null] } satisfies Row,
            ...pieces.map((piece): Row => ({ kind: "line", depth: 0, cells: [piece.label, null, null, null, piece.amount, null] })),
          ]),
    ],
  );
}

// ── What is due ─────────────────────────────────────────────────────────────────────────────────

/** The unpaid invoices of one day, one month (as "2026-11") or LATE, added up. */
export type DueGroup = { key: string; invoices: number; amount: Decimal };
/**
 * What brings the unpaid invoices back to what customers owe: `advances`, money paid ahead, and
 * `over`, what stood against invoices on that day beyond what they came to (a receipt cancelled
 * since, with another entered in its place).
 */
export type PaidAhead = { advances: Decimal; over: Decimal };

const dueLabel = (key: string, by: Step, on: string) => (key === LATE ? "Overdue" : by === "month" ? stepLabel(`${key}-01`, "month", key === on.slice(0, 7) ? on : `${key}-01`, null) : key === on ? `${formatIsoDate(key)}, the same day` : formatIsoDate(key));

/**
 * What customers have to pay, by the day or the month it falls due: what is already late first and
 * apart, then what is still to come.
 */
export function dueTable(groups: readonly DueGroup[], ahead: PaidAhead, filter: Pick<BalanceFilter, "on" | "by">, told: Told): LinkedTable {
  const late = groups.find((group) => group.key === LATE) ?? { key: LATE, invoices: 0, amount: ZERO };
  const coming = groups.filter((group) => group.key !== LATE).sort((a, b) => (a.key < b.key ? -1 : 1));
  const unpaid = late.amount.plus(sum(coming.map((group) => group.amount)));
  const line = (group: DueGroup): Row => ({ kind: "line", depth: 0, cells: [dueLabel(group.key, filter.by, filter.on), String(group.invoices), group.amount], ...(group.invoices > 0 ? { link: { to: "due", id: group.key } } : {}) });
  const last = (kind: "grand" | "total" | "line", label: string, invoices: string | null, amount: Decimal): Row => ({ kind, depth: 0, cells: [label, invoices, amount] });
  const paidAhead = ahead.advances.plus(ahead.over);
  // The books hold what is unpaid on invoices in Trade receivables, less anything set against them twice.
  const difference = told.books === null ? null : unpaid.minus(ahead.over).minus(told.books.receivable);
  return linked(
    {
      title: BALANCE_VIEWS.due.title,
      period: withWords(`As at the end of ${formatIsoDate(filter.on)}, by the ${filter.by} each invoice falls due`, told.words),
      columns: [
        { label: filter.by === "day" ? "Due on" : "Due in", numeric: false },
        { label: "Invoices", numeric: true },
        { label: "Amount due", numeric: true },
      ],
      notes: [
        "What is still to pay on each posted invoice and opening balance, by its due date. An invoice due on the day itself is not overdue yet.",
        ...(told.branch ? [BRANCH_NOTE] : []),
        ...aheadNote(told.datedAhead),
        ...(difference !== null && !difference.isZero() ? [`The unpaid invoices and the Trade receivables account in the books ${DISAGREE}`] : []),
      ],
    },
    [
      { ...line(late), kind: "total" },
      { kind: "heading", depth: 0, cells: [coming.length === 0 ? "Nothing more to come" : "Still to come", null, null] },
      ...coming.map(line),
      last("grand", "Total unpaid invoices", String(late.invoices + coming.reduce((count, group) => count + group.invoices, 0)), unpaid),
      // Only on a day that is past, when something has been taken back since and entered again.
      ...(ahead.over.isZero() ? [] : [last("line", "Set against invoices on that day, and taken back since", null, ahead.over.neg())]),
      // Under what they are compared with, before the money paid ahead, which the books hold in an account of its own.
      ...(told.books === null || difference === null ? [] : [last("total", "Trade receivables, in the books", null, told.books.receivable), last("total", "Difference", null, difference)]),
      ...(ahead.advances.isZero() ? [] : [last("line", "Paid ahead, not yet set against an invoice", null, ahead.advances.neg())]),
      ...(paidAhead.isZero() ? [] : [last("total", "Owed, less what is in credit", null, unpaid.minus(paidAhead))]),
    ],
  );
}

/** One unpaid invoice (or opening balance) and whose it is. */
export type DueItem = { customerId: string; code: string | null; customer: string; phone: string | null; kind: "invoice" | "opening"; id: string; number: string | null; date: string; dueDate: string; total: Decimal; unpaid: Decimal };

/** The invoices of one day, one month or LATE, under their customers, the largest first. `most` keeps a screen short; a file holds them all. */
export function dueItemsTable(items: readonly DueItem[], key: string, filter: Pick<BalanceFilter, "on" | "by">, words: string | null, most: number | null = null): LinkedTable {
  const byCustomer = new Map<string, DueItem[]>();
  for (const item of items) byCustomer.set(item.customerId, [...(byCustomer.get(item.customerId) ?? []), item]);
  const groups = [...byCustomer.values()]
    .map((own) => ({ own: own.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : (a.number ?? "").localeCompare(b.number ?? ""))), amount: sum(own.map((item) => item.unpaid)) }))
    .sort((a, b) => b.amount.comparedTo(a.amount) || a.own[0].customer.localeCompare(b.own[0].customer));
  const rows = groups.flatMap(({ own, amount }): Row[] => [
    { kind: "heading", depth: 0, cells: [`${own[0].customer}${own[0].code ? ` (${own[0].code})` : ""}`, own[0].phone, null, null, null, amount], link: { to: "customer", id: own[0].customerId } },
    ...own.map((item): Row => {
      const days = daysBetween(item.dueDate, filter.on);
      return { kind: "line", depth: 2, cells: [item.number ?? "Opening balance", formatIsoDate(item.date), formatIsoDate(item.dueDate), days > 0 ? String(days) : null, item.total, item.unpaid], ...(item.kind === "invoice" ? { link: { to: "invoice", id: item.id } } : {}) };
    }),
  ]);
  const cut = most !== null && rows.length > most;
  return linked(
    {
      title: key === LATE ? "Overdue invoices" : `Invoices due ${filter.by === "day" ? "on" : "in"} ${dueLabel(key, filter.by, filter.on)}`,
      period: withWords(`As at the end of ${formatIsoDate(filter.on)}`, words),
      columns: [
        { label: "Customer and invoice", numeric: false },
        { label: "Date", numeric: false },
        { label: "Due", numeric: false },
        { label: "Days late", numeric: true },
        { label: "Invoice amount", numeric: true },
        { label: "Still to pay", numeric: true },
      ],
      notes: cut ? ["There are more invoices than one page shows. The total is of all of them, and the Excel and CSV files hold them all."] : [],
    },
    [
      { kind: "grand", depth: 0, cells: [`Total: ${many(items.length, "invoice", "invoices")} of ${many(groups.length, "customer", "customers")}`, null, null, null, null, sum(items.map((item) => item.unpaid))] },
      ...(cut ? rows.slice(0, most) : rows),
    ],
  );
}
