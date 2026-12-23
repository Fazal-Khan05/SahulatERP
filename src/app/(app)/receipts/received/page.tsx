import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Field } from "@/components/field";
import { PageLoading } from "@/components/page-loading";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { requireTenant } from "@/lib/auth/session";
import { UserError } from "@/lib/errors";
import { formatAmount } from "@/lib/money";
import { SCREEN_LIMIT, getPaymentsReceived, loadReceivedFilter } from "@/modules/payments-received/queries";
import { COUNTING_RULE, REPORT_ABOUT, REPORT_TITLE, VIEWS, received, receivedQuery, type View } from "@/modules/payments-received/rules";
import { METHOD_LABELS, RECEIPT_METHODS } from "@/modules/receipts/rules";
import { listBranches } from "@/modules/tenant/queries";
import { can, seesBranch } from "@/modules/tenant/rules";
import { ReportTableView } from "../../reports/_parts/report-table";
import { Sections } from "../_parts/screens";

export const metadata: Metadata = { title: REPORT_TITLE };

export default function PaymentsReceivedPage({ searchParams }: PageProps<"/receipts/received">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <PaymentsReceived searchParams={searchParams} />
    </Suspense>
  );
}

const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
const HERE = "/receipts/received";

async function PaymentsReceived({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  if (!session.modules.collections || !can(session.role, "receipt.read")) {
    return (
      <>
        <PageHead title={REPORT_TITLE} />
        <p className="text-muted-foreground">{session.modules.collections ? "Your role does not include receipts." : "Collections is switched off for this company."}</p>
      </>
    );
  }
  const [filter, branches] = await Promise.all([loadReceivedFilter(session, await searchParams), listBranches(session)]);
  const { table, column, keys, sums } = await getPaymentsReceived(session, filter, SCREEN_LIMIT).catch((error: unknown) => {
    if (error instanceof UserError) notFound();
    throw error;
  });
  const mine = branches.filter((branch) => seesBranch(session.branchIds, branch.id));
  const isOpen = filter.open !== null;
  // Opening a row keeps the period it was in, so going back shows the same table.
  const hrefs = keys.map((key) => (key === null ? null : isOpen ? `/receipts/${key}` : `${HERE}?${receivedQuery(filter, { open: key })}`));
  // Each view opens with a period of its own: this month by day, the fiscal year by month, every year by year.
  const viewHref = (view: View) => `${HERE}?${receivedQuery(filter, { view, from: null, to: null, open: null })}`;
  const facts = [
    { label: "Received", value: formatAmount(received(sums)), testId: "received-total" },
    { label: sums.payments === 1 ? "Payment" : "Payments", value: String(sums.payments), testId: "received-count" },
    { label: "Cheques not cleared yet", value: formatAmount(sums.waiting), testId: "received-waiting" },
  ];

  return (
    <>
      {isOpen ? (
        <p className="mb-2 text-sm">
          <Link href={`${HERE}?${receivedQuery(filter, { open: null })}`} className="text-muted-foreground underline-offset-4 hover:underline">
            Back to {VIEWS[filter.view].label.toLowerCase()}
          </Link>
        </p>
      ) : null}
      <PageHead title={isOpen ? table.title : REPORT_TITLE} sub={isOpen ? undefined : REPORT_ABOUT} />
      {isOpen ? null : <Sections current="/receipts/received" />}
      <div className="flex max-w-6xl flex-col gap-5">
        {isOpen ? null : (
          <Card>
            <nav aria-label="Show payments" className="mb-4 flex flex-wrap gap-1">
              {(Object.keys(VIEWS) as View[]).map((view) => (
                <Link
                  key={view}
                  href={viewHref(view)}
                  aria-current={view === filter.view ? "page" : undefined}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${view === filter.view ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {VIEWS[view].label}
                </Link>
              ))}
            </nav>
            {/* A plain form: what was asked for travels in the address, so a report can be bookmarked, printed and downloaded as shown. The key gives a fresh form to each address. */}
            <form key={receivedQuery(filter)} method="get" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="view" value={filter.view} />
              <Field label="From" name="from" type="date" defaultValue={filter.from} required />
              <Field label="To" name="to" type="date" defaultValue={filter.to} required />
              {mine.length > 1 ? (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="branch">Branch</Label>
                  <select id="branch" name="branch" defaultValue={filter.branchId ?? ""} className={SELECT}>
                    <option value="">{session.branchIds === null ? "Whole company" : "All my branches"}</option>
                    {mine.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="flex flex-col gap-2">
                <Label htmlFor="method">Method</Label>
                <select id="method" name="method" defaultValue={filter.method ?? ""} className={SELECT}>
                  <option value="">All methods</option>
                  {RECEIPT_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {METHOD_LABELS[method]}
                    </option>
                  ))}
                </select>
              </div>
              <Field label="Customer name or code" name="q" defaultValue={filter.search} placeholder="Everyone" autoComplete="off" maxLength={80} />
              <Button type="submit">Show</Button>
            </form>
          </Card>
        )}

        <Card>
          <dl className="mb-4 flex flex-wrap gap-x-10 gap-y-2 text-sm">
            {facts.map((fact) => (
              <div key={fact.testId}>
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd className="text-lg font-bold tabular-nums" data-testid={fact.testId}>
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mb-4 max-w-3xl text-sm text-muted-foreground" data-testid="counting-rule">
            {COUNTING_RULE}
          </p>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" data-testid="report-period">
              {table.period}
            </p>
            <div className="flex flex-wrap gap-2">
              <a href={`${HERE}/export?${receivedQuery(filter)}&format=xlsx`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Download Excel
              </a>
              <a href={`${HERE}/export?${receivedQuery(filter)}&format=csv`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Download CSV
              </a>
              <Link href={`/print/payments-received?${receivedQuery(filter)}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Print
              </Link>
            </div>
          </div>
          {keys.every((key) => key === null) ? <Empty>No payments in this period.</Empty> : null}
          {/* The rule is above the table here; a file or a printed page has it under the table. */}
          <ReportTableView table={{ ...table, notes: table.notes.filter((note) => note !== COUNTING_RULE) }} links={{ column, hrefs }} />
        </Card>
      </div>
    </>
  );
}
