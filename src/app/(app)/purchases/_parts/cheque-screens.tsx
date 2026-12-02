import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { requireTenant } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { formatIsoDate } from "@/modules/currencies/rules";
import { getPaymentChoices, listCheques } from "@/modules/supplier-payments/queries";
import { CHEQUE_STATUS_LABELS, chequeDue, readChequeFilter, type ChequeStatus } from "@/modules/supplier-payments/rules";
import { can } from "@/modules/tenant/rules";
import { clearChequeAction, stopChequeAction } from "./payment-actions";
import { Pill, Refused, Sections } from "./screens";

// The register of cheques issued to suppliers (Batch C; Fast Accounts' "post-dated cheque
// issued"): every cheque by the date written on it, with its supplier, amount and status, and
// for one still waiting for the bank, marking it cleared on a day or stopping it with a reason.

const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
const INPUT = "h-8 rounded-lg border border-input bg-card px-2 text-sm";
const first = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
const STATUS_CHOICES: { value: ChequeStatus | "all"; label: string }[] = [
  { value: "issued", label: "Waiting for the bank" },
  { value: "cleared", label: CHEQUE_STATUS_LABELS.cleared },
  { value: "stopped", label: CHEQUE_STATUS_LABELS.stopped },
  { value: "all", label: "All" },
];

export async function ChequesScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  if (!can(session.role, "supplier_payment.read") || !session.modules.purchasing) return <Refused title="Cheques issued">Only an owner, an accountant or an auditor can see cheques issued to suppliers.</Refused>;
  const query = await searchParams;
  const filter = readChequeFilter({ status: first(query.status), supplier: first(query.supplier), from: first(query.from), to: first(query.to) });
  const [{ rows, more, waiting, books }, choices] = await Promise.all([listCheques(session, filter), getPaymentChoices(session)]);
  const manage = can(session.role, "supplier_payment.manage");
  const today = todayIso(new Date());
  const back = `/purchases/cheques?${new URLSearchParams(Object.entries({ status: filter.status, supplier: filter.supplierId ?? "", from: filter.from ?? "", to: filter.to ?? "" }).filter(([, v]) => v !== "")).toString()}`;
  return (
    <>
      <PageHead title="Cheques issued" sub="Cheques handed to suppliers, by the date written on them: what the bank has yet to pay, what it paid, and what was stopped." />
      <Sections session={session} current="/purchases/cheques" />
      <Card className="mb-4 max-w-6xl">
        <form method="get" className="grid gap-3 sm:grid-cols-[12rem_1fr_10rem_10rem_auto] sm:items-end">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="status" className="text-sm font-medium">
              Status
            </label>
            <select id="status" name="status" defaultValue={filter.status} className={SELECT}>
              {STATUS_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="supplier" className="text-sm font-medium">
              Supplier
            </label>
            <select id="supplier" name="supplier" defaultValue={filter.supplierId ?? ""} className={SELECT}>
              <option value="">Every supplier</option>
              {choices.suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="from" className="text-sm font-medium">
              Cheque dated from
            </label>
            <input id="from" name="from" type="date" defaultValue={filter.from ?? ""} className={INPUT} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="to" className="text-sm font-medium">
              to
            </label>
            <input id="to" name="to" type="date" defaultValue={filter.to ?? ""} className={INPUT} />
          </div>
          <button type="submit" className="h-10 rounded-xl border border-input bg-card px-3.5 text-sm font-semibold transition-colors hover:bg-accent/60 hover:text-ink">
            Show
          </button>
        </form>
      </Card>
      <Card className="max-w-6xl">
        <p className="mb-3 text-sm" data-testid="cheques-waiting">
          Waiting for the bank, all suppliers: <span className="font-semibold tabular-nums">{formatAmount(waiting)}</span>
          {books !== null ? (
            <span className="text-muted-foreground">
              {" "}
              (the account Cheques issued, not yet presented holds <span className="tabular-nums">{formatAmount(books)}</span>)
            </span>
          ) : null}
          .
        </p>
        {rows.length === 0 ? (
          <Empty>No cheque matches.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Cheques issued" className="w-full min-w-[900px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Due (date on cheque)</th>
                  <th className="py-2 pr-4 font-medium">Cheque</th>
                  <th className="py-2 pr-4 font-medium">Supplier</th>
                  <th className="py-2 pr-4 font-medium">Drawn on</th>
                  <th className="py-2 pr-4 font-medium">Payment</th>
                  <th className="py-2 pr-4 text-right font-medium">Amount</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  {manage ? <th className="py-2 font-medium" /> : null}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((row, index) => {
                  const due = chequeDue(row.chequeDate, today);
                  return (
                    <tr key={row.paymentId} className="align-top" data-testid={`cheque-row-${index + 1}`}>
                      <td className="py-2 pr-4 whitespace-nowrap">
                        {formatIsoDate(row.chequeDate)}
                        {row.status === "issued" ? <span className="block text-xs text-muted-foreground">{due.due ? "due now" : `in ${due.days} day${due.days === 1 ? "" : "s"}`}</span> : null}
                      </td>
                      <td className="py-2 pr-4 whitespace-nowrap">{row.chequeNumber}</td>
                      <td className="py-2 pr-4">{row.supplierName}</td>
                      <td className="py-2 pr-4">{row.accountName}</td>
                      <td className="py-2 pr-4 whitespace-nowrap">
                        <Link href={`/purchases/payments/${row.paymentId}`} className="underline-offset-4 hover:underline">
                          {row.paymentNumber}
                        </Link>
                        <span className="block text-xs text-muted-foreground">handed over {formatIsoDate(row.paymentDate)}</span>
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{formatAmount(row.amount)}</td>
                      <td className="py-2 pr-4">
                        <Pill label={CHEQUE_STATUS_LABELS[row.status]} strong={row.status === "issued"} />
                        {row.status === "cleared" && row.clearedOn ? <span className="block text-xs text-muted-foreground">on {formatIsoDate(row.clearedOn)}</span> : null}
                        {row.status === "stopped" && row.stoppedOn ? <span className="block text-xs text-muted-foreground">on {formatIsoDate(row.stoppedOn)}: {row.stopReason}</span> : null}
                      </td>
                      {manage ? (
                        <td className="py-2">
                          {row.status === "issued" ? (
                            <div className="flex flex-col gap-2">
                              <ActionForm action={clearChequeAction.bind(null, row.paymentId, back)} submitLabel="Mark cleared" compact>
                                <input aria-label={`Cleared on, cheque ${row.chequeNumber}`} name="date" type="date" defaultValue={today < row.chequeDate ? row.chequeDate : today} required className={INPUT} />
                              </ActionForm>
                              <details>
                                <summary className="cursor-pointer text-xs text-muted-foreground">Stop this cheque</summary>
                                <ActionForm action={stopChequeAction.bind(null, row.paymentId, back)} submitLabel="Stop cheque" compact className="mt-2">
                                  <input aria-label={`Stopped on, cheque ${row.chequeNumber}`} name="date" type="date" defaultValue={today} required className={INPUT} />
                                  <input aria-label={`Reason, cheque ${row.chequeNumber}`} name="reason" required maxLength={300} placeholder="Reason" autoComplete="off" className={INPUT} />
                                </ActionForm>
                              </details>
                            </div>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {more ? <p className="mt-3 text-sm text-muted-foreground">Showing the first 500 cheques. Narrow the dates to see the rest.</p> : null}
      </Card>
    </>
  );
}
