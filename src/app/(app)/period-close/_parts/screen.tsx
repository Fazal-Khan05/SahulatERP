import Decimal from "decimal.js";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { buttonVariants } from "@/components/ui/button";
import { requireTenant } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { formatIsoDate } from "@/modules/currencies/rules";
import { fiscalYearLabel, periodName } from "@/modules/numbering/rules";
import { getChecklist, getJournalLines, getPeriodsAndCloses } from "@/modules/period-close/queries";
import { defaultMonth, yearStates } from "@/modules/period-close/rules";
import { can } from "@/modules/tenant/rules";
import { closeYearAction, lockMonthAction, undoYearCloseAction } from "./actions";

// Period close (batch G): the month-end checklist read from the books, the month's lock, and the
// year-end close.

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export async function PeriodCloseScreen({ searchParams }: { searchParams: Search }) {
  const session = await requireTenant();
  if (!can(session.role, "period_close.read")) {
    return (
      <>
        <PageHead title="Period close" />
        <p className="text-muted-foreground">Only an owner, an accountant or an auditor can see the period close.</p>
      </>
    );
  }
  if (session.branchIds !== null) {
    return (
      <>
        <PageHead title="Period close" />
        <p className="text-muted-foreground">The books are closed by someone who works in every branch.</p>
      </>
    );
  }
  const today = todayIso(new Date());
  const { periods, closes } = await getPeriodsAndCloses(session);
  const asked = one((await searchParams).month);
  const month = periods.find((period) => period.startsOn === asked)?.startsOn ?? defaultMonth(periods, today);
  const period = periods.find((p) => p.startsOn === month) ?? null;
  const lines = month ? await getChecklist(session, month) : [];
  const waiting = lines.filter((line) => !line.done).length;
  const years = yearStates(periods, closes, today).reverse();
  const owner = can(session.role, "period.manage");
  const closer = can(session.role, "year_close.post");
  const undoer = can(session.role, "year_close.undo");
  const closeLines = await Promise.all(years.map((year) => (year.close ? getJournalLines(session, year.close.journalId) : Promise.resolve([]))));

  return (
    <>
      <PageHead title="Period close" sub="Check a month from the books, lock it, and close the year once all twelve months are locked." />
      <div className="flex max-w-4xl flex-col gap-5">
        {periods.length === 0 ? (
          <Card>
            <Empty>No fiscal year is open yet. An owner opens one under Settings, Fiscal periods.</Empty>
          </Card>
        ) : (
          <Card title="Month-end checklist">
            <form method="get" className="mb-4 flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1.5 text-sm font-medium" htmlFor="month">
                Month
                <select id="month" name="month" defaultValue={month ?? undefined} className="h-8 rounded-lg border border-input bg-card px-2 text-sm font-normal">
                  {periods.map((p) => (
                    <option key={p.id} value={p.startsOn}>
                      {periodName(p.startsOn)}
                      {p.locked ? " (locked)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className={buttonVariants({ variant: "outline", size: "sm" })}>
                Show
              </button>
            </form>
            {period ? (
              <>
                <p className="mb-3 text-sm" data-testid="month-status">
                  <strong>{periodName(period.startsOn)}</strong>, {formatIsoDate(period.startsOn)} to {formatIsoDate(period.endsOn)}:{" "}
                  {period.locked ? "locked." : waiting === 0 ? "nothing waiting, ready to lock." : `${waiting} thing${waiting === 1 ? "" : "s"} still waiting.`}
                </p>
                <ul aria-label="Checklist" className="divide-y rounded-lg border">
                  {lines.map((line) => (
                    <li key={line.key} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-sm" data-testid={`check-${line.key}`} data-done={line.done}>
                      <div>
                        <span aria-hidden className={line.done ? "text-accent-foreground" : "text-destructive"}>
                          {line.done ? "✓ " : "• "}
                        </span>
                        <span className={line.done ? "text-muted-foreground" : "font-medium"}>{line.label}</span>
                        {line.done ? null : <p className="text-xs text-muted-foreground">{line.hint}</p>}
                      </div>
                      {line.done ? null : (
                        <Link href={line.href} className="text-sm underline-offset-4 hover:underline">
                          Open
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
                {owner ? (
                  <div className="mt-4">
                    {period.locked ? (
                      <ActionForm action={lockMonthAction.bind(null, period.id, false)} submitLabel={`Unlock ${periodName(period.startsOn)}`} compact />
                    ) : (
                      <>
                        {waiting > 0 ? <p className="mb-2 text-sm text-muted-foreground">The month can still be locked; what is waiting then stays out of it.</p> : null}
                        <ActionForm action={lockMonthAction.bind(null, period.id, true)} submitLabel={`Lock ${periodName(period.startsOn)}`} compact />
                      </>
                    )}
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-muted-foreground">An owner locks the month once its checklist is clear.</p>
                )}
              </>
            ) : null}
          </Card>
        )}

        {years.length > 0 ? (
          <Card title="Year-end close">
            <p className="mb-3 text-sm text-muted-foreground">
              Closing a year posts one journal on its last day that moves the year&apos;s income and expenses to Retained earnings. Every month must be
              locked first, and years are closed in order. The reports still show a closed year&apos;s profit and loss as it was. While a year is closed
              none of its months can be unlocked; an owner can undo the close with a reason.
            </p>
            <div className="flex flex-col gap-4">
              {years.map((year, index) => (
                <section key={year.yearStart} aria-label={`Fiscal year ${fiscalYearLabel(year.yearStart)}`} className="rounded-lg border p-3">
                  <h3 className="text-sm font-bold">Fiscal year {fiscalYearLabel(year.yearStart)}</h3>
                  <p className="mt-1 text-sm" data-testid={`year-${year.yearStart}`}>
                    {formatIsoDate(year.yearStart)} to {formatIsoDate(year.yearEnd)}. {year.lockedMonths} of {year.months} months locked.{" "}
                    {year.close ? (
                      <>
                        Closed by {year.close.number}: {new Decimal(year.close.profit).isNegative() ? "a loss of " : "a profit of "}
                        {formatAmount(new Decimal(year.close.profit).abs())} moved to retained earnings.
                      </>
                    ) : (
                      (year.blocked ?? "Ready to close.")
                    )}
                  </p>
                  {year.close && closeLines[index].length > 0 ? (
                    <details className="mt-2 text-sm">
                      <summary className="cursor-pointer text-muted-foreground">The closing journal</summary>
                      <table aria-label={`Closing journal ${year.close.number}`} className="mt-2 w-full max-w-2xl text-left text-sm">
                        <thead className="border-b text-muted-foreground">
                          <tr>
                            <th className="py-1 pr-4 font-medium">Account</th>
                            <th className="py-1 pr-4 text-right font-medium">Debit</th>
                            <th className="py-1 text-right font-medium">Credit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {closeLines[index].map((line, i) => (
                            <tr key={i}>
                              <td className="py-1 pr-4">{line.account}</td>
                              <td className="py-1 pr-4 text-right tabular-nums">{new Decimal(line.debit).isZero() ? "" : formatAmount(new Decimal(line.debit))}</td>
                              <td className="py-1 text-right tabular-nums">{new Decimal(line.credit).isZero() ? "" : formatAmount(new Decimal(line.credit))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  ) : null}
                  {!year.close && !year.blocked && closer ? (
                    <div className="mt-3">
                      <ActionForm action={closeYearAction.bind(null, year.yearStart)} submitLabel={`Close ${fiscalYearLabel(year.yearStart)}`} compact />
                    </div>
                  ) : null}
                  {year.close && undoer ? (
                    <div className="mt-3">
                      <ActionForm action={undoYearCloseAction.bind(null, year.yearStart)} submitLabel={`Undo the close of ${fiscalYearLabel(year.yearStart)}`}>
                        <Field label="Why it is undone" name="reason" maxLength={300} autoComplete="off" required />
                      </ActionForm>
                    </div>
                  ) : null}
                  {closes.some((c) => c.yearStart === year.yearStart && c.status === "reversed") ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Undone before:{" "}
                      {closes
                        .filter((c) => c.yearStart === year.yearStart && c.status === "reversed")
                        .map((c) => `${c.number} (${c.reverseReason})`)
                        .join("; ")}
                    </p>
                  ) : null}
                </section>
              ))}
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
