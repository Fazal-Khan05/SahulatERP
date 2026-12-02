import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { buttonVariants } from "@/components/ui/button";
import { requireTenant, type TenantSession } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { getBranchTransfer, listBranchTransfers, listPlaces, type BranchTransferStatus } from "@/modules/branch-transfers/queries";
import { formatIsoDate } from "@/modules/currencies/rules";
import { listItemChoices } from "@/modules/inventory/queries";
import { formatQuantity } from "@/modules/inventory/rules";
import { can } from "@/modules/tenant/rules";
import { listWarehouses } from "@/modules/warehouses/queries";
import { receiveBranchTransferAction, sendBranchTransferAction } from "./actions";
import { StockLinesForm } from "./lines-form";

// Stock sent from a warehouse of one branch to a warehouse of another: sent, on the road, then
// received. The list sits under the ordinary transfers; each transfer has a page of its own.

const LABELS: Record<BranchTransferStatus, string> = { in_transit: "On the way", received: "Received" };

function StatusPill({ status, testId }: { status: BranchTransferStatus; testId?: string }) {
  const tone = status === "received" ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground";
  return (
    <span data-testid={testId} className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
      {LABELS[status]}
    </span>
  );
}

function Refused({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <PageHead title={title} />
      <p className="text-muted-foreground">{children}</p>
    </>
  );
}

function Back() {
  return (
    <p className="mb-2 text-sm">
      <Link href="/stock/transfers" className="text-muted-foreground underline-offset-4 hover:underline">
        Stock transfers
      </Link>
    </p>
  );
}

/** The transfers between branches this member may see, under the ordinary transfers. */
export async function BranchTransfersCard({ session }: { session: TenantSession }) {
  const [{ rows, more }, places] = await Promise.all([listBranchTransfers(session), listPlaces(session)]);
  const branches = new Set(places.map((place) => place.branchId));
  // Nothing to say in a company of one branch.
  if (rows.length === 0 && branches.size < 2) return null;
  return (
    <Card title="Between branches" className="mt-5 max-w-4xl">
      <p className="mb-3 text-sm text-muted-foreground">Goods sent to another branch are on the way until that branch receives them. Each branch&apos;s books show its own stock.</p>
      {can(session.role, "stock_transfer.manage") && branches.size >= 2 ? (
        <p className="mb-4">
          <Link href="/stock/transfers/branches/new" className={buttonVariants({ variant: "outline" })}>
            Send to another branch
          </Link>
        </p>
      ) : null}
      {rows.length === 0 ? (
        <Empty>Nothing has been sent between branches yet.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label="Transfers between branches" className="w-full min-w-[620px] text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-2 pr-4 font-medium">Number</th>
                <th className="py-2 pr-4 font-medium">Sent</th>
                <th className="py-2 pr-4 font-medium">From</th>
                <th className="py-2 pr-4 font-medium">To</th>
                <th className="py-2 pr-4 text-right font-medium">Items</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-4 font-medium whitespace-nowrap">
                    <Link href={`/stock/transfers/branches/${row.id}`} className="underline-offset-4 hover:underline">
                      {row.number}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(row.sentDate)}</td>
                  <td className="py-2 pr-4">{row.from}</td>
                  <td className="py-2 pr-4">{row.to}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{row.lines}</td>
                  <td className="py-2">
                    <StatusPill status={row.status} />
                    {row.receivable ? <span className="ml-2 text-xs font-semibold">To receive</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more ? <p className="mt-3 text-sm text-muted-foreground">Showing the newest 200.</p> : null}
    </Card>
  );
}

export async function NewBranchTransferScreen() {
  const session = await requireTenant();
  if (!can(session.role, "stock_transfer.manage") || !session.modules.inventory) {
    return <Refused title="Send to another branch">Only an owner, an accountant or the warehouse can send stock.</Refused>;
  }
  const [own, places, items] = await Promise.all([listWarehouses(session), listPlaces(session), listItemChoices(session)]);
  // A member of some branches sends from theirs to the others'; one who works in every branch
  // may send from any to a warehouse of another branch, which the database checks again.
  const mine = new Set(session.branchIds ?? []);
  const destinations = places.filter((place) => session.branchIds === null || !mine.has(place.branchId));
  if (own.length === 0 || destinations.length === 0 || new Set(places.map((place) => place.branchId)).size < 2) {
    return (
      <>
        <Back />
        <Refused title="Send to another branch">Goods are sent between warehouses of two branches, and this company has warehouses in only one. An owner adds branches and warehouses under Settings, Branches.</Refused>
      </>
    );
  }
  return (
    <>
      <Back />
      <PageHead title="Send to another branch" sub="The goods leave your warehouse when you press Send, at what they cost, and are on the way until the other branch receives them." />
      <Card className="max-w-4xl">
        <StockLinesForm
          action={sendBranchTransferAction}
          mode="branch"
          clientKey={randomUUID()}
          warehouses={own.map((warehouse) => ({ id: warehouse.id, name: `${warehouse.name} (${warehouse.branch})` }))}
          toWarehouses={destinations.map((place) => ({ id: place.warehouseId, name: `${place.warehouse} (${place.branch})` }))}
          items={items.map((item) => ({ code: item.code, name: item.name, unit: item.unit }))}
          initial={{ date: todayIso(new Date()), warehouseId: "", toWarehouseId: "", reason: "", note: "", lines: [] }}
        />
      </Card>
    </>
  );
}

export async function BranchTransferScreen({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireTenant();
  if (!can(session.role, "stock_transfer.read") || !session.modules.inventory) {
    return <Refused title="Stock transfer">Your role does not include stock transfers.</Refused>;
  }
  const { id } = await params;
  const transfer = await getBranchTransfer(session, id);
  if (!transfer) notFound();
  return (
    <>
      <Back />
      <PageHead title={transfer.number} sub={transfer.note ?? undefined} />
      <div className="flex max-w-4xl flex-col gap-5">
        <Card>
          <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">From</dt>
            <dd>{transfer.from}</dd>
            <dt className="text-muted-foreground">To</dt>
            <dd>{transfer.to}</dd>
            <dt className="text-muted-foreground">Sent</dt>
            <dd>{formatIsoDate(transfer.sentDate)}</dd>
            {transfer.receivedDate ? (
              <>
                <dt className="text-muted-foreground">Received</dt>
                <dd>{formatIsoDate(transfer.receivedDate)}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Status</dt>
            <dd>
              <StatusPill status={transfer.status} testId="document-status" />
              <span className="text-muted-foreground">
                {transfer.status === "received" ? " Never changed. To undo it, send the goods back." : " The goods have left and are in neither warehouse until they are received."}
              </span>
            </dd>
            {transfer.value ? (
              <>
                <dt className="text-muted-foreground">Worth</dt>
                <dd className="tabular-nums">{formatAmount(transfer.value)}</dd>
              </>
            ) : null}
          </dl>
          <div className="overflow-x-auto">
            <table aria-label="Transfer lines" className="w-full min-w-[420px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Item code</th>
                  <th className="py-2 pr-4 font-medium">Item</th>
                  <th className="py-2 pr-2 text-right font-medium">Quantity</th>
                  <th className="py-2 pr-4 font-medium">Unit</th>
                  {transfer.value ? <th className="py-2 text-right font-medium">Worth</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y">
                {transfer.lines.map((line) => (
                  <tr key={line.id}>
                    <td className="py-2 pr-4 font-medium whitespace-nowrap">{line.code}</td>
                    <td className="py-2 pr-4">{line.name}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{formatQuantity(line.quantity)}</td>
                    <td className="py-2 pr-4 text-muted-foreground">{line.unit}</td>
                    {transfer.value ? <td className="py-2 text-right tabular-nums">{line.value ? formatAmount(line.value) : ""}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        {transfer.receivable ? (
          <Card title="Receive these goods" className="max-w-xl">
            <p className="mb-3 text-sm text-muted-foreground">
              Everything on the list arrives in {transfer.to}, worth what it left at. If something is short or broken, receive it all and then take the loss out with a stock adjustment, which says why.
            </p>
            <ActionForm action={receiveBranchTransferAction.bind(null, transfer.id)} submitLabel="Receive">
              <Field label="Day the goods arrived" name="date" type="date" defaultValue={todayIso(new Date())} required className="w-44" />
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
