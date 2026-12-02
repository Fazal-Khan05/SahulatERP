import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { requireTenant, type TenantSession } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { getWriteOff, listWriteOffs, openForWriteOff } from "@/modules/bad-debts/queries";
import { formatIsoDate } from "@/modules/currencies/rules";
import { customerChoices, getRefund, getRefundable, listRefunds, moneyAccountChoices, type JournalLine } from "@/modules/customer-refunds/queries";
import { SOURCE_WORDS, creditTotal } from "@/modules/customer-refunds/rules";
import { can } from "@/modules/tenant/rules";
import { cancelRefundAction, refundAction, undoWriteOffAction, writeOffAction } from "./money-back-actions";
import { Refused, Sections } from "./parts";

// Batch D: money paid back to a customer (refunds), and bad debts written off. Kept by the owner
// and an accountant who work in every branch, read by the auditor too.

const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
type Kind = "refund" | "writeOff";
const PERMISSION = { refund: "customer_refund", writeOff: "bad_debt" } as const;
const TITLE = { refund: "Refunds to customers", writeOff: "Bad debts written off" } as const;

/** Why this member cannot open the refund or write-off screens, or null. */
function refusal(session: TenantSession, kind: Kind): string | null {
  if (!session.modules.collections) return "Collections is switched off for this company.";
  if (!can(session.role, `${PERMISSION[kind]}.read`)) return `Your role does not include ${kind === "refund" ? "refunds to customers" : "bad debts"}.`;
  if (session.branchIds !== null) return "These are kept by someone who works in every branch.";
  return null;
}
const manages = (session: TenantSession, kind: Kind) => can(session.role, `${PERMISSION[kind]}.manage`) && session.branchIds === null;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

function Status({ status, undone }: { status: "posted" | "cancelled"; undone?: boolean }) {
  return status === "posted" ? (
    <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-accent-foreground">Posted</span>
  ) : (
    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">{undone ? "Undone" : "Cancelled"}</span>
  );
}

function Books({ title, lines }: { title: string; lines: JournalLine[] }) {
  if (lines.length === 0) return null;
  return (
    <Card title={title}>
      <div className="overflow-x-auto">
        <table aria-label={title} className="w-full min-w-[480px] text-left text-sm">
          <thead className="border-b text-muted-foreground">
            <tr>
              <th className="py-2 pr-4 font-medium">Account</th>
              <th className="py-2 pr-4 font-medium">What</th>
              <th className="py-2 pr-4 text-right font-medium">Debit</th>
              <th className="py-2 text-right font-medium">Credit</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {lines.map((line, index) => (
              <tr key={index}>
                <td className="py-2 pr-4">{line.account}</td>
                <td className="py-2 pr-4 text-muted-foreground">{line.description}</td>
                <td className="py-2 pr-4 text-right tabular-nums">{line.debit.isZero() ? "" : formatAmount(line.debit)}</td>
                <td className="py-2 text-right tabular-nums">{line.credit.isZero() ? "" : formatAmount(line.credit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function TakeBackCard({ action, title, label, about, dateLabel }: { action: Parameters<typeof ActionForm>[0]["action"]; title: string; label: string; about: string; dateLabel: string }) {
  return (
    <Card title={title}>
      <div>
        <p className="mb-3 text-sm text-muted-foreground">{about}</p>
        <ActionForm action={action} submitLabel={label}>
          <div className="grid max-w-2xl gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <Field label={dateLabel} name="date" type="date" defaultValue={todayIso(new Date())} required />
            <Field label="Why" name="reason" maxLength={300} autoComplete="off" required />
          </div>
        </ActionForm>
      </div>
    </Card>
  );
}

/** A form that only chooses the customer, for a page opened without one. */
async function ChooseCustomer({ session, action }: { session: TenantSession; action: string }) {
  const customers = await customerChoices(session);
  return (
    <Card>
      <form method="get" action={action} className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-64 flex-col gap-1.5">
          <Label htmlFor="customer">Customer</Label>
          <select id="customer" name="customer" className={SELECT} required>
            <option value="">Choose a customer</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit">Continue</Button>
      </form>
    </Card>
  );
}

// ── Refunds ─────────────────────────────────────────────────────────────────────────────────────

export async function RefundsScreen() {
  const session = await requireTenant();
  const refused = refusal(session, "refund");
  if (refused) return <Refused title={TITLE.refund} reason={refused} />;
  const rows = await listRefunds(session);
  return (
    <>
      <PageHead title={TITLE.refund} sub="Money paid back to a customer out of cash or the bank, against their credit: an advance not used, an overpayment, or a credit note's credit." />
      <Sections session={session} current="/recovery/refunds" />
      <div className="flex max-w-5xl flex-col gap-5">
        {manages(session, "refund") ? (
          <div>
            <Link href="/recovery/refunds/new" className={buttonVariants({ size: "sm" })}>
              Pay money back
            </Link>
          </div>
        ) : null}
        <Card>
          {rows.length === 0 ? (
            <Empty>Nothing paid back yet.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table aria-label="Refunds" className="w-full min-w-[600px] text-left text-sm">
                <thead className="border-b text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Number</th>
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Customer</th>
                    <th className="py-2 pr-4 font-medium">Paid out of</th>
                    <th className="py-2 pr-4 text-right font-medium">Amount</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 pr-4 font-medium whitespace-nowrap">
                        <Link href={`/recovery/refunds/${row.id}`} className="underline-offset-4 hover:underline">
                          {row.number}
                        </Link>
                      </td>
                      <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(row.date)}</td>
                      <td className="py-2 pr-4">{row.customer}</td>
                      <td className="py-2 pr-4">{row.account}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{formatAmount(row.amount)}</td>
                      <td className="py-2">
                        <Status status={row.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

export async function NewRefundScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  const refused = refusal(session, "refund") ?? (manages(session, "refund") ? null : "Only the owner or an accountant pays money back to a customer.");
  if (refused) return <Refused title="Pay money back" reason={refused} />;
  const customerId = one((await searchParams).customer);
  const head = <PageHead title="Pay money back" sub="Pays part or all of a customer's credit back to them, out of cash or the bank. It takes its own number and can be cancelled with a reason." />;
  if (!customerId) {
    return (
      <>
        {head}
        <Sections session={session} current="/recovery/refunds" />
        <div className="max-w-3xl">
          <ChooseCustomer session={session} action="/recovery/refunds/new" />
        </div>
      </>
    );
  }
  const [customers, sources, accounts] = await Promise.all([customerChoices(session), getRefundable(session, customerId), moneyAccountChoices(session)]);
  const customer = customers.find((c) => c.id === customerId);
  if (!customer) notFound();
  const total = creditTotal(sources);
  return (
    <>
      {head}
      <Sections session={session} current="/recovery/refunds" />
      <div className="flex max-w-4xl flex-col gap-5">
        <Card title={`${customer.label}: credit that may be paid back`}>
          <div>
            {sources.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="refund-credit">
                This customer has no credit to pay back. A cheque counts once it has cleared.
              </p>
            ) : (
              <>
                <table aria-label="Credit" className="mb-3 w-full max-w-xl text-left text-sm">
                  <tbody className="divide-y">
                    {sources.map((s) => (
                      <tr key={s.id}>
                        <td className="py-1.5 pr-4">
                          {SOURCE_WORDS[s.kind]} {s.number}
                        </td>
                        <td className="py-1.5 pr-4 whitespace-nowrap">{formatIsoDate(s.date)}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatAmount(s.left)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-sm font-semibold" data-testid="refund-credit">
                  In all: {formatAmount(total)}
                </p>
              </>
            )}
          </div>
        </Card>
        {sources.length > 0 ? (
          <Card title="Refund">
            <div>
              <ActionForm action={refundAction.bind(null, customerId)} submitLabel="Pay money back">
                {/* One key for this refund, however many times it is sent: it is recorded once. */}
                <input type="hidden" name="clientKey" value={randomUUID()} />
                <div className="grid gap-4 sm:grid-cols-[10rem_10rem_minmax(0,1fr)]">
                  <Field label="Date" name="date" type="date" defaultValue={todayIso(new Date())} required />
                  <Field label="Amount" name="amount" inputMode="decimal" autoComplete="off" defaultValue={total.toFixed(2)} required />
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="accountId">Paid out of</Label>
                    <select id="accountId" name="accountId" className={SELECT} required>
                      <option value="">Choose a cash or bank account</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <Field label="Reference (cheque or slip no.)" name="reference" maxLength={60} autoComplete="off" />
                  <Field label="Note" name="memo" maxLength={300} autoComplete="off" />
                </div>
              </ActionForm>
            </div>
          </Card>
        ) : null}
        <Link href={`/recovery/customers/${customerId}`} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          Back to {customer.label}
        </Link>
      </div>
    </>
  );
}

export async function RefundScreen({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireTenant();
  const refused = refusal(session, "refund");
  if (refused) return <Refused title="Refund" reason={refused} />;
  const found = await getRefund(session, (await params).id);
  if (!found) notFound();
  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/recovery/refunds" className="text-muted-foreground underline-offset-4 hover:underline">
          {TITLE.refund}
        </Link>
      </p>
      <PageHead title={found.number} sub={`${formatAmount(found.amount)} paid back to ${found.customer} out of ${found.account}, ${formatIsoDate(found.date)}.`} />
      <div className="flex max-w-5xl flex-col gap-5">
        <p className="text-sm" data-testid="document-status">
          <Status status={found.status} /> From: {found.used.map((u) => `${u.what} (${formatAmount(u.amount)})`).join(", ")}.{found.reference ? ` Reference ${found.reference}.` : ""}
          {found.memo ? ` ${found.memo}` : ""}
          {found.cancelReason ? ` Cancelled: ${found.cancelReason}.` : ""}
        </p>
        <Books title="In the books" lines={found.journal} />
        <Books title="Taken back" lines={found.reversal} />
        {found.status === "posted" && manages(session, "refund") ? (
          <TakeBackCard
            action={cancelRefundAction.bind(null, found.id)}
            title="Cancel this refund"
            label="Cancel refund"
            dateLabel="Cancelled on"
            about="A refund entered by mistake is taken back with a reversal on the day you choose: the money is back in the account and the credit is the customer's again."
          />
        ) : null}
      </div>
    </>
  );
}

// ── Bad debts ───────────────────────────────────────────────────────────────────────────────────

export async function WriteOffsScreen() {
  const session = await requireTenant();
  const refused = refusal(session, "writeOff");
  if (refused) return <Refused title={TITLE.writeOff} reason={refused} />;
  const rows = await listWriteOffs(session);
  return (
    <>
      <PageHead title={TITLE.writeOff} sub="What customers owed that will not be collected, written off to Bad debts. It releases no commission, and the sales tax stays as declared." />
      <Sections session={session} current="/recovery/write-offs" />
      <div className="flex max-w-5xl flex-col gap-5">
        {manages(session, "writeOff") ? (
          <div>
            <Link href="/recovery/write-offs/new" className={buttonVariants({ size: "sm" })}>
              Write off a bad debt
            </Link>
          </div>
        ) : null}
        <Card>
          {rows.length === 0 ? (
            <Empty>Nothing written off.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table aria-label="Write-offs" className="w-full min-w-[600px] text-left text-sm">
                <thead className="border-b text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Number</th>
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Customer</th>
                    <th className="py-2 pr-4 font-medium">Why</th>
                    <th className="py-2 pr-4 text-right font-medium">Amount</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 pr-4 font-medium whitespace-nowrap">
                        <Link href={`/recovery/write-offs/${row.id}`} className="underline-offset-4 hover:underline">
                          {row.number}
                        </Link>
                      </td>
                      <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(row.date)}</td>
                      <td className="py-2 pr-4">{row.customer}</td>
                      <td className="py-2 pr-4">{row.reason}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{formatAmount(row.amount)}</td>
                      <td className="py-2">
                        <Status status={row.status} undone />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

export async function NewWriteOffScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  const refused = refusal(session, "writeOff") ?? (manages(session, "writeOff") ? null : "Only the owner or an accountant writes off a bad debt.");
  if (refused) return <Refused title="Write off a bad debt" reason={refused} />;
  const customerId = one((await searchParams).customer);
  const head = (
    <PageHead
      title="Write off a bad debt"
      sub="Writes off all or part of what a customer owes on one or more invoices, to Bad debts. The invoices leave the overdue list. It can be undone; money that comes in later is then a normal receipt."
    />
  );
  if (!customerId) {
    return (
      <>
        {head}
        <Sections session={session} current="/recovery/write-offs" />
        <div className="max-w-3xl">
          <ChooseCustomer session={session} action="/recovery/write-offs/new" />
        </div>
      </>
    );
  }
  const [customers, open] = await Promise.all([customerChoices(session), openForWriteOff(session, customerId)]);
  const customer = customers.find((c) => c.id === customerId);
  if (!customer) notFound();
  return (
    <>
      {head}
      <Sections session={session} current="/recovery/write-offs" />
      <div className="flex max-w-4xl flex-col gap-5">
        <Card title={`${customer.label}: unpaid invoices`}>
          <div>
            {open.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing is unpaid.</p>
            ) : (
              <ActionForm action={writeOffAction.bind(null, customerId)} submitLabel="Write off">
                <input type="hidden" name="clientKey" value={randomUUID()} />
                <div className="overflow-x-auto">
                  <table aria-label="Unpaid invoices" className="w-full min-w-[560px] text-left text-sm">
                    <thead className="border-b text-muted-foreground">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Number</th>
                        <th className="py-2 pr-4 font-medium">Due</th>
                        <th className="py-2 pr-4 text-right font-medium">Still owed</th>
                        <th className="py-2 font-medium">Write off</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {open.map((item) => (
                        <tr key={item.id}>
                          <td className="py-2 pr-4 whitespace-nowrap">{item.number ?? "Opening balance"}</td>
                          <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(item.dueDate)}</td>
                          <td className="py-2 pr-4 text-right tabular-nums">{formatAmount(item.outstanding)}</td>
                          <td className="py-2">
                            <input
                              aria-label={`Write off of ${item.number ?? "the opening balance"}`}
                              name={`amount:${item.id}`}
                              inputMode="decimal"
                              autoComplete="off"
                              placeholder={item.outstanding.toFixed(2)}
                              className="h-8 w-36 rounded-lg border border-input bg-transparent px-2 text-right text-sm"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
                  <Field label="Date" name="date" type="date" defaultValue={todayIso(new Date())} required />
                  <Field label="Why" name="reason" maxLength={300} autoComplete="off" required placeholder="Such as: shop closed, owner cannot be traced" />
                </div>
                <p className="text-sm text-muted-foreground">
                  Commission is never released on what is written off. Sales tax already declared on these invoices stays declared; ask your tax adviser before claiming any of it back.
                </p>
              </ActionForm>
            )}
          </div>
        </Card>
        <Link href={`/recovery/customers/${customerId}`} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          Back to {customer.label}
        </Link>
      </div>
    </>
  );
}

export async function WriteOffScreen({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireTenant();
  const refused = refusal(session, "writeOff");
  if (refused) return <Refused title="Write-off" reason={refused} />;
  const found = await getWriteOff(session, (await params).id);
  if (!found) notFound();
  const tax = found.lines.reduce((sum, l) => sum.plus(l.taxPart), found.amount.minus(found.amount));
  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/recovery/write-offs" className="text-muted-foreground underline-offset-4 hover:underline">
          {TITLE.writeOff}
        </Link>
      </p>
      <PageHead title={found.number} sub={`${formatAmount(found.amount)} of what ${found.customer} owed, written off on ${formatIsoDate(found.date)}: ${found.reason}`} />
      <div className="flex max-w-5xl flex-col gap-5">
        <p className="text-sm" data-testid="document-status">
          <Status status={found.status} undone /> {found.lines.map((l) => `${l.number} (${formatAmount(l.amount)})`).join(", ")}.
          {found.cancelReason && found.cancelDate ? ` Undone on ${formatIsoDate(found.cancelDate)}: ${found.cancelReason}.` : ""}
        </p>
        {tax.gt(0) ? (
          <p className="text-sm text-muted-foreground" data-testid="write-off-tax">
            Of this, {formatAmount(tax)} was sales tax on the invoices. It stays as declared; ask your tax adviser before claiming any of it back.
          </p>
        ) : null}
        <Books title="In the books" lines={found.journal} />
        <Books title="Taken back" lines={found.reversal} />
        {found.status === "posted" && manages(session, "writeOff") ? (
          <TakeBackCard
            action={undoWriteOffAction.bind(null, found.id)}
            title="Undo this write-off"
            label="Undo write-off"
            dateLabel="Undone on"
            about="Undoing takes the write-off back with a reversal on the day you choose: the invoices are owed again, and money that comes in is recorded as a normal receipt."
          />
        ) : null}
      </div>
    </>
  );
}

// ── On a customer ───────────────────────────────────────────────────────────────────────────────

/** The two buttons on a customer's pages, for the owner and an accountant who work in every branch. */
export function CustomerMoneyLinks({ session, customerId }: { session: TenantSession; customerId: string }) {
  if (!session.modules.collections) return null;
  const refund = manages(session, "refund");
  const writeOff = manages(session, "writeOff");
  if (!refund && !writeOff) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {refund ? (
        <Link href={`/recovery/refunds/new?customer=${customerId}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
          Pay money back
        </Link>
      ) : null}
      {writeOff ? (
        <Link href={`/recovery/write-offs/new?customer=${customerId}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
          Write off a bad debt
        </Link>
      ) : null}
    </div>
  );
}
