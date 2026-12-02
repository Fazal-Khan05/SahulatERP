import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { buttonVariants } from "@/components/ui/button";
import { requireTenant } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { formatIsoDate } from "@/modules/currencies/rules";
import { getPaymentChoices } from "@/modules/supplier-payments/queries";
import { getRefund, listRefundSources, listRefunds } from "@/modules/supplier-refunds/queries";
import { REFUND_STATUS_LABELS } from "@/modules/supplier-refunds/rules";
import { can } from "@/modules/tenant/rules";
import { cancelRefundAction, recordRefundAction } from "./payment-actions";
import { RefundForm } from "./refund-form";
import { Back, Pill, Refused, Sections } from "./screens";

// Money back from a supplier (Batch C): a supplier pays back what is left of a payment made
// ahead, or what it owes for goods sent back after the bill was paid.

const NO_REFUNDS = "Only an owner, an accountant or an auditor can see money back from suppliers.";
const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
const first = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

export async function RefundsScreen() {
  const session = await requireTenant();
  if (!can(session.role, "supplier_payment.read") || !session.modules.purchasing) return <Refused title="Money back from suppliers">{NO_REFUNDS}</Refused>;
  const { rows, more } = await listRefunds(session);
  return (
    <>
      <PageHead title="Money back from suppliers" sub="Money a supplier paid back: an advance not used, an overpayment, or goods sent back after the bill was paid." />
      <Sections session={session} current="/purchases/refunds" />
      {can(session.role, "supplier_payment.manage") ? (
        <p className="mb-4">
          <Link href="/purchases/refunds/new" className={buttonVariants()}>
            New money back
          </Link>
        </p>
      ) : null}
      <Card className="max-w-5xl">
        {rows.length === 0 ? (
          <Empty>No money back from a supplier yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Money back from suppliers" className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Number</th>
                  <th className="py-2 pr-4 font-medium">Date</th>
                  <th className="py-2 pr-4 font-medium">Supplier</th>
                  <th className="py-2 pr-4 font-medium">Into</th>
                  <th className="py-2 pr-4 text-right font-medium">Amount</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 pr-4 font-medium whitespace-nowrap">
                      <Link href={`/purchases/refunds/${row.id}`} className="underline-offset-4 hover:underline">
                        {row.number}
                      </Link>
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(row.date)}</td>
                    <td className="py-2 pr-4">{row.supplierName}</td>
                    <td className="py-2 pr-4">{row.accountName}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{formatAmount(row.amount)}</td>
                    <td className="py-2">
                      <Pill label={REFUND_STATUS_LABELS[row.status]} strong={row.status === "posted"} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {more ? <p className="mt-3 text-sm text-muted-foreground">Showing the newest 200.</p> : null}
      </Card>
    </>
  );
}

export async function NewRefundScreen({ searchParams }: { searchParams: Promise<{ supplier?: string | string[]; branch?: string | string[] }> }) {
  const session = await requireTenant();
  if (!can(session.role, "supplier_payment.manage") || !session.modules.purchasing) return <Refused title="New money back">Only an owner or an accountant can record money back from a supplier.</Refused>;
  const query = await searchParams;
  const choices = await getPaymentChoices(session);
  const supplier = choices.suppliers.find((row) => row.id === first(query.supplier));
  const branch = choices.branches.find((row) => row.id === first(query.branch)) ?? (choices.branches.length === 1 ? choices.branches[0] : undefined);
  const back = <Back href="/purchases/refunds" label="Money back from suppliers" />;
  if (!supplier || !branch) {
    return (
      <>
        {back}
        <PageHead title="New money back" sub="Choose the supplier who paid back. What it holds of yours is then listed." />
        <Card className="max-w-xl">
          <form method="get" className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="supplier" className="text-sm font-medium">
                Supplier
              </label>
              <select id="supplier" name="supplier" defaultValue={first(query.supplier)} required className={SELECT}>
                <option value="">Choose a supplier</option>
                {choices.suppliers.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.label}
                  </option>
                ))}
              </select>
            </div>
            {choices.branches.length > 1 ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="branch" className="text-sm font-medium">
                  Branch
                </label>
                <select id="branch" name="branch" defaultValue={first(query.branch)} required className={SELECT}>
                  <option value="">Choose a branch</option>
                  {choices.branches.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <button type="submit" className={`${buttonVariants()} self-start`}>
              Continue
            </button>
          </form>
        </Card>
      </>
    );
  }
  const sources = await listRefundSources(session, supplier.id, branch.id);
  return (
    <>
      {back}
      <PageHead title={`Money back from ${supplier.label}`} sub={`${branch.label} branch. It gets its number when it is recorded.`} />
      <Card className="max-w-4xl">
        {sources.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="nothing-held">
            This supplier holds nothing of yours in this branch: no payment made ahead is left unused, and no goods sent back are still owed for.
          </p>
        ) : choices.accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">Money comes into a cash or bank account, and the chart of accounts has none in use.</p>
        ) : (
          <RefundForm
            action={recordRefundAction.bind(null, supplier.id, branch.id, randomUUID())}
            accounts={choices.accounts}
            sources={sources.map((source) => ({ kind: source.kind, id: source.id, number: source.number, date: formatIsoDate(source.date), left: source.left.toFixed(2), amount: "" }))}
            today={todayIso(new Date())}
          />
        )}
      </Card>
    </>
  );
}

export async function RefundScreen({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireTenant();
  if (!can(session.role, "supplier_payment.read") || !session.modules.purchasing) return <Refused title="Money back">{NO_REFUNDS}</Refused>;
  const { id } = await params;
  const refund = await getRefund(session, id);
  if (!refund) notFound();
  const journals = can(session.role, "journal.read");
  return (
    <>
      <Back href="/purchases/refunds" label="Money back from suppliers" />
      <PageHead title={refund.number} sub={refund.note ?? undefined} />
      <div className="flex max-w-4xl flex-col gap-5">
        <Card>
          <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Supplier</dt>
            <dd>
              <Link href={`/suppliers/${refund.supplierId}`} className="underline-offset-4 hover:underline">
                {refund.supplierName}
              </Link>
            </dd>
            <dt className="text-muted-foreground">Came back on</dt>
            <dd>{formatIsoDate(refund.date)}</dd>
            <dt className="text-muted-foreground">Into</dt>
            <dd>{refund.accountName}</dd>
            <dt className="text-muted-foreground">Branch</dt>
            <dd>{refund.branchName}</dd>
            {refund.reference ? (
              <>
                <dt className="text-muted-foreground">Reference</dt>
                <dd>{refund.reference}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Amount</dt>
            <dd className="tabular-nums" data-testid="refund-amount">
              {formatAmount(refund.amount)}
            </dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd>
              <Pill label={REFUND_STATUS_LABELS[refund.status]} strong={refund.status === "posted"} testId="document-status" />
              {refund.status === "cancelled" ? (
                <span className="text-muted-foreground">
                  {" "}
                  on {refund.cancelledOn ? formatIsoDate(refund.cancelledOn) : ""}: {refund.cancelReason}. Its journal was reversed.
                </span>
              ) : null}
            </dd>
            {journals ? (
              <>
                <dt className="text-muted-foreground">In the books</dt>
                <dd>
                  <Link href={`/journals/${refund.journalId}`} className="underline-offset-4 hover:underline">
                    See the journal
                  </Link>
                  {refund.reversalJournalId ? (
                    <>
                      {" "}
                      and{" "}
                      <Link href={`/journals/${refund.reversalJournalId}`} className="underline-offset-4 hover:underline">
                        its reversal
                      </Link>
                    </>
                  ) : null}
                </dd>
              </>
            ) : null}
          </dl>
          <table aria-label="Taken back from" className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-2 pr-4 font-medium">Taken back from</th>
                <th className="py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {refund.sources.map((source) => (
                <tr key={`${source.kind}-${source.id}`}>
                  <td className="py-2 pr-4">
                    {source.kind === "payment" ? (
                      <Link href={`/purchases/payments/${source.id}`} className="underline-offset-4 hover:underline">
                        {source.number}
                      </Link>
                    ) : (
                      <Link href={`/purchases/returns/${source.id}`} className="underline-offset-4 hover:underline">
                        {source.number}
                      </Link>
                    )}{" "}
                    <span className="text-muted-foreground">{source.kind === "payment" ? "paid ahead" : "goods sent back"}</span>
                  </td>
                  <td className="py-2 text-right tabular-nums">{formatAmount(source.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        {refund.status === "posted" && can(session.role, "supplier_payment.manage") ? (
          <Card title="Cancel this money back">
            <p className="mb-3 text-sm text-muted-foreground">For money back recorded by mistake. Its journal is reversed on the day given, and what it took back is left with the supplier again. It keeps its number, marked cancelled, with the reason.</p>
            <ActionForm action={cancelRefundAction.bind(null, refund.id)} submitLabel="Cancel money back" className="max-w-md">
              <Field label="Cancelled on" name="date" id="cancel-date" type="date" defaultValue={todayIso(new Date())} required />
              <Field label="Reason" name="reason" required maxLength={300} autoComplete="off" placeholder="Such as: entered twice" />
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
