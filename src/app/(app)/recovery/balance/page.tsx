import Decimal from "decimal.js";
import { CalendarClock, type LucideIcon, PiggyBank, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Field } from "@/components/field";
import { PageLoading } from "@/components/page-loading";
import { Card, PageHead } from "@/components/page-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { requireTenant } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { allowedFilter, getBalanceSummary, seesSalesPeople } from "@/modules/recovery/balance-queries";
import { BALANCE_VIEWS, NONE, balanceQuery, monthStart, readBalanceFilter, type BalanceView, type LinkedTable, type OwingTotals, type RowLink } from "@/modules/recovery/balance-rules";
import type { Cell } from "@/modules/reports/rules";
import { listBranches } from "@/modules/tenant/queries";
import { can } from "@/modules/tenant/rules";
import { Refused, Sections, recoveryRefusal } from "../_parts/parts";
import { LinkedTableView, type OnPhone } from "./_parts/linked-table";

export const metadata: Metadata = { title: "Balance summary" };

export default function BalanceSummaryPage({ searchParams }: PageProps<"/recovery/balance">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <Balance searchParams={searchParams} />
    </Suspense>
  );
}

const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";

function Choice({ name, label, value, children }: { name: string; label: string; value: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-[9rem] flex-col gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <select id={name} name={name} defaultValue={value} className={SELECT}>
        {children}
      </select>
    </div>
  );
}

function Tile({ label, value, note, testId, icon: Icon, tone }: { label: string; value: string; note: string; testId: string; icon: LucideIcon; tone: string }) {
  return (
    <div className="surface rise flex min-w-0 flex-col gap-3 p-4 sm:p-5" data-testid={testId}>
      <span className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-slate-600">{label}</span>
        <span aria-hidden="true" className={`grid size-9 flex-none place-items-center rounded-xl ${tone}`}>
          <Icon className="size-[19px]" />
        </span>
      </span>
      <span className="font-heading text-[22px] leading-none font-extrabold tracking-[-0.02em] [overflow-wrap:anywhere] tabular-nums sm:text-[26px]">{value}</span>
      <span className="text-[13px] text-muted-foreground">{note}</span>
    </div>
  );
}

const customers = (count: number) => `${count} ${count === 1 ? "customer" : "customers"}`;

/** For some branches only there is no money paid ahead to show: it belongs to the whole company. */
function Totals({ totals, ofBranch }: { totals: OwingTotals; ofBranch: boolean }) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Tile label="Owed to you" value={formatAmount(totals.owed)} note={customers(totals.owing)} testId="total-owed" icon={Wallet} tone="bg-accent text-accent-foreground" />
      <Tile label="Of which overdue" value={formatAmount(totals.overdue)} note={customers(totals.overdueCustomers)} testId="total-overdue" icon={CalendarClock} tone="bg-rose-50 text-rose-700" />
      {ofBranch && totals.inCredit === 0 ? null : <Tile label="In credit (paid ahead)" value={formatAmount(totals.credit)} note={`${customers(totals.inCredit)}, not taken off the total owed`} testId="total-credit" icon={PiggyBank} tone="bg-emerald-50 text-emerald-700" />}
    </div>
  );
}

/** One table with its period, its files and its printed page. */
function Report({ report, query, nameAt, hrefOf, onPhone, id, close }: { report: LinkedTable; query: (extra?: Record<string, string>) => string; nameAt?: number; hrefOf: (link: RowLink) => string | null; onPhone?: OnPhone; id?: string; close?: string }) {
  return (
    <Card>
      <div id={id} className="mb-3 flex scroll-mt-24 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] leading-snug font-bold">{report.table.title.replace(/^Balance summary: /, "").replace(/^./, (first) => first.toUpperCase())}</h2>
          <p className="text-sm text-muted-foreground" data-testid="report-period">
            {report.table.period}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={`/recovery/balance/export?${query({ format: "xlsx" })}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Download Excel
          </a>
          <a href={`/recovery/balance/export?${query({ format: "csv" })}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Download CSV
          </a>
          <Link href={`/print/balance-summary?${query()}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Print
          </Link>
          {close ? (
            <Link href={close} scroll={false} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Close
            </Link>
          ) : null}
        </div>
      </div>
      <LinkedTableView report={report} nameAt={nameAt} hrefOf={hrefOf} onPhone={onPhone} />
    </Card>
  );
}

// What customers owe, three ways: who owes it, how it changed, and when it is due. What was asked
// for travels in the address, so a report can be bookmarked, printed and downloaded as shown.
async function Balance({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  const refused = recoveryRefusal(session);
  if (refused) return <Refused title="Balance summary" reason={refused} />;
  const today = todayIso(new Date());
  const filter = allowedFilter(session, readBalanceFilter(await searchParams, today));
  const [summary, branches] = await Promise.all([getBalanceSummary(session, filter), listBranches(session)]);
  const withPerson = seesSalesPeople(session);
  const here = (change: Record<string, string | null> = {}) => `/recovery/balance?${balanceQuery(filter, change)}`;
  // From one part to another the filters stay, and the day carries over.
  const tab = (view: BalanceView) => {
    const on = filter.view === "change" ? filter.to : filter.on;
    return view === "change" ? here({ view, on: null, open: null, by: filter.by, to: on, from: filter.view === "change" ? filter.from : monthStart(on, filter.by === "month" ? -11 : 0) }) : here({ view, on, from: null, to: null, open: null, by: view === "due" ? filter.by : null });
  };
  const hrefOf = (link: RowLink) => {
    if (link.to === "due") return `${here({ open: link.id })}#invoices`;
    if (link.to === "invoice") return session.modules.sales && can(session.role, "sales.read") ? `/sales/${link.id}` : null;
    const to = filter.view === "change" ? filter.to : filter.on;
    return `/recovery/statements?${new URLSearchParams({ customer: link.id, from: monthStart(to), to })}`;
  };
  const cityShown = filter.city !== null && filter.city !== NONE && !summary.cities.some((city) => city.toLowerCase() === filter.city?.toLowerCase());
  const personShown = filter.personId !== null && filter.personId !== NONE && !summary.people.some((person) => person.id === filter.personId);
  // On a phone a customer's phone, city and salesperson go under their name, and the last payment is left to the statement.
  const owingOnPhone: OnPhone = {
    hide: withPerson ? [0, 2, 3, 4, 7, 8] : [0, 2, 3, 6, 7],
    under: (cells, kind) => (kind !== "line" ? "" : cells.slice(2, withPerson ? 5 : 4).filter((cell) => typeof cell === "string" && cell !== "").join(" · ")),
  };
  // Each day or month: what it came to at its end, with what changed it under its name. It starts where the row above ends.
  const changeOnPhone: OnPhone = {
    hide: [1, 2, 3, 4],
    under: ([, start, sales, received, other, end], kind) => {
      const said = (label: string, cell: Cell) => (cell instanceof Decimal ? [`${label} ${formatAmount(cell)}`] : []);
      if (end === null) return said("Came to", other).join("");
      return [...(kind === "grand" ? said("Owed at start", start) : []), ...said("New sales", sales), ...said("Received", received), ...said("Returns and corrections", other)].join(" · ");
    },
  };
  // An invoice: what is still to pay on it, with its due date and how late it is under its number.
  const invoicesOnPhone: OnPhone = {
    hide: [1, 2, 3, 4],
    under: ([, , due, days], kind) => (kind !== "line" ? "" : `Due ${due}${days === null ? "" : `, ${days} ${days === "1" ? "day" : "days"} late`}`),
  };

  return (
    <>
      <PageHead title="Balance summary" sub="The money customers owe you: who owes it, how it changed, and when it is due." />
      <Sections session={session} current="/recovery/balance" />
      <div className="flex max-w-6xl flex-col gap-5">
        <nav aria-label="Balance summary" className="flex flex-wrap gap-1.5">
          {(Object.keys(BALANCE_VIEWS) as BalanceView[]).map((view) => (
            <Link key={view} href={tab(view)} aria-current={view === filter.view ? "page" : undefined} className={buttonVariants({ variant: view === filter.view ? "default" : "outline", size: "sm" })}>
              {BALANCE_VIEWS[view].tab}
            </Link>
          ))}
        </nav>
        <Card>
          <form key={balanceQuery(filter)} method="get" className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="view" value={filter.view} />
            {filter.view === "change" ? (
              <>
                <Field label="From" name="from" type="date" defaultValue={filter.from} max={today} required />
                <Field label="To" name="to" type="date" defaultValue={filter.to} max={today} required />
              </>
            ) : (
              <Field label="As at" name="on" type="date" defaultValue={filter.on} max={today} required />
            )}
            {filter.view === "owing" ? null : (
              <Choice name="by" label="Show" value={filter.by}>
                <option value="day">Day by day</option>
                <option value="month">Month by month</option>
              </Choice>
            )}
            <Choice name="city" label="City" value={filter.city ?? ""}>
              <option value="">All cities</option>
              {cityShown ? <option value={filter.city ?? ""}>{filter.city}</option> : null}
              {summary.cities.map((city) => (
                <option key={city} value={city.toLowerCase() === filter.city?.toLowerCase() ? (filter.city ?? city) : city}>
                  {city}
                </option>
              ))}
              <option value={NONE}>No city</option>
            </Choice>
            {withPerson ? (
              <Choice name="person" label="Salesperson" value={filter.personId ?? ""}>
                <option value="">Everyone</option>
                {personShown ? <option value={filter.personId ?? ""}>The one chosen</option> : null}
                {summary.people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
                <option value={NONE}>No salesperson</option>
              </Choice>
            ) : null}
            {branches.length > 1 ? (
              <Choice name="branch" label="Branch" value={filter.branchId ?? ""}>
                <option value="">{session.branchIds === null ? "Whole company" : "All my branches"}</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </Choice>
            ) : null}
            <Button type="submit">Show</Button>
          </form>
        </Card>
        {summary.totals ? <Totals totals={summary.totals} ofBranch={summary.ofBranch} /> : null}
        <Report report={summary.main} query={(extra) => balanceQuery(filter, { open: null, ...extra })} nameAt={filter.view === "owing" ? 1 : 0} hrefOf={hrefOf} onPhone={filter.view === "owing" ? owingOnPhone : filter.view === "change" ? changeOnPhone : undefined} />
        {summary.detail ? <Report id="invoices" close={here({ open: null })} report={summary.detail} query={(extra) => balanceQuery(filter, extra)} hrefOf={hrefOf} onPhone={invoicesOnPhone} /> : null}
      </div>
    </>
  );
}
