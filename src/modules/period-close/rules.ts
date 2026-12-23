// The month-end checklist and the year-end close (batch G): the words and the rules that need no
// database. The checks themselves are worked out by app.period_close_checklist
// (drizzle/0053_period_close_fixed_assets.sql).

/** One line of the checklist as the database gives it: what, of which kind, how many. */
export type ChecklistRow = { item: string; part: string; waiting: number };

/** One line of the checklist as the screen shows it. */
export type CheckLine = { key: string; label: string; waiting: number; done: boolean; href: string; hint: string };

const LINES: Record<string, { label: (n: number) => string; done: string; href: string; hint: string }> = {
  "drafts:sales": { label: (n) => `${n} sales draft${n === 1 ? "" : "s"} dated in the month`, done: "No sales drafts", href: "/sales", hint: "Post or delete each delivery note, invoice and credit note left as a draft." },
  "drafts:receipts": { label: (n) => `${n} receipt draft${n === 1 ? "" : "s"} dated in the month`, done: "No receipt drafts", href: "/receipts", hint: "Post or delete each receipt left as a draft." },
  "drafts:purchases": { label: (n) => `${n} purchase draft${n === 1 ? "" : "s"} dated in the month`, done: "No purchase drafts", href: "/purchases/all", hint: "Goods received, supplier bills, payments and returns left as drafts." },
  "drafts:stock": { label: (n) => `${n} inventory draft${n === 1 ? "" : "s"} dated in the month`, done: "No inventory drafts", href: "/stock/transfers", hint: "Inventory transfers and adjustments left as drafts." },
  "drafts:journals": { label: (n) => `${n} journal draft${n === 1 ? "" : "s"} dated in the month`, done: "No journal drafts", href: "/journals", hint: "Post or delete each manual journal left as a draft." },
  "stock_counts:stock": { label: (n) => `${n} inventory count${n === 1 ? "" : "s"} waiting to be posted`, done: "No inventory counts waiting", href: "/stock/counts", hint: "Counts dated in the month or before that are not yet posted." },
  "payroll:payroll": { label: () => "The month's payroll run is not approved", done: "Payroll approved, or nobody employed", href: "/payroll/runs", hint: "Work out, review and approve the month's run." },
  "banks:banks": { label: (n) => `${n} bank account${n === 1 ? "" : "s"} not reconciled to the month's end`, done: "Every bank account reconciled to the month's end", href: "/cash-bank/reconcile", hint: "Bring in the bank's statement to the month's last day and match every entry up to it." },
  "goods_not_billed:purchases": { label: (n) => `${n} goods received note${n === 1 ? "" : "s"} not billed`, done: "All goods received are billed", href: "/purchases/grni", hint: "Goods received by the month's end that no supplier bill has billed in full." },
  "unbalanced:books": { label: () => "The trial balance does not balance", done: "The trial balance balances", href: "/reports/trial-balance", hint: "Debits and credits to the month's end are not equal. Tell support." },
};

/** The checklist in the order the screen shows it; a line the database did not give is left out. */
export function checklist(rows: readonly ChecklistRow[], month: string): CheckLine[] {
  const end = monthEnd(month);
  const byKey = new Map(rows.map((row) => [`${row.item}:${row.part}`, Number(row.waiting)]));
  return Object.entries(LINES)
    .filter(([key]) => byKey.has(key))
    .map(([key, line]) => {
      const waiting = byKey.get(key) ?? 0;
      const href = key === "unbalanced:books" ? `${line.href}?from=${month}&to=${end}` : line.href;
      return { key, label: waiting > 0 ? line.label(waiting) : line.done, waiting, done: waiting === 0, href, hint: line.hint };
    });
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The last day of the month a date falls in. */
export function monthEnd(date: string): string {
  const [year, month] = date.split("-").map(Number);
  return `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
}

/** The last day of a fiscal year that starts on `yearStart`. */
export function yearEnd(yearStart: string): string {
  const [year, month] = yearStart.split("-").map(Number);
  const last = new Date(Date.UTC(year + 1, month - 1, 0));
  return `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-${pad(last.getUTCDate())}`;
}

export type PeriodState = { id: string; yearStart: string; startsOn: string; endsOn: string; locked: boolean };

/**
 * The month the checklist opens on when none is asked for: the first month that has ended and is
 * still open; else the last month that has ended; else the first month there is.
 */
export function defaultMonth(periods: readonly PeriodState[], today: string): string | null {
  const ended = periods.filter((period) => period.endsOn <= today);
  return ended.find((period) => !period.locked)?.startsOn ?? ended.at(-1)?.startsOn ?? periods[0]?.startsOn ?? null;
}

export type YearClose = { id: string; yearStart: string; number: string; profit: string; status: "posted" | "reversed"; journalId: string; reverseReason: string | null };

export type YearState = {
  yearStart: string;
  yearEnd: string;
  lockedMonths: number;
  months: number;
  ended: boolean;
  close: YearClose | null;
  /** Why it cannot be closed now, or null when it can. */
  blocked: string | null;
};

/** Where each fiscal year stands for its close, oldest first. */
export function yearStates(periods: readonly PeriodState[], closes: readonly YearClose[], today: string): YearState[] {
  const years = [...new Set(periods.map((period) => period.yearStart))].sort();
  return years.map((yearStart) => {
    const months = periods.filter((period) => period.yearStart === yearStart);
    const lockedMonths = months.filter((period) => period.locked).length;
    const end = yearEnd(yearStart);
    const ended = end <= today;
    const close = closes.find((row) => row.yearStart === yearStart && row.status === "posted") ?? null;
    const blocked = close
      ? "The year is closed."
      : !ended
        ? "The year has not ended yet."
        : lockedMonths < months.length
          ? `Lock every month first: ${months.length - lockedMonths} still open.`
          : null;
    return { yearStart, yearEnd: end, lockedMonths, months: months.length, ended, close, blocked };
  });
}

/** A reason for undoing a close: 3 to 300 characters. */
export function readReason(raw: unknown): { ok: true; reason: string } | { ok: false; reason: string } {
  const reason = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (reason.length < 3 || reason.length > 300) return { ok: false, reason: "Say why, in 3 to 300 characters." };
  return { ok: true, reason };
}
