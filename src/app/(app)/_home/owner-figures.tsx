import { HandCoins, Landmark, type LucideIcon, PiggyBank, ShoppingCart, TrendingDown, TrendingUp } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/page-parts";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field } from "@/components/field";
import { requireTenant } from "@/lib/auth/session";
import { logFailure } from "@/lib/errors";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { formatIsoDate } from "@/modules/currencies/rules";
import { getOwnerFigures } from "@/modules/reports/queries";
import { filterQuery, readFilter } from "@/modules/reports/rules";
import { listBranches } from "@/modules/tenant/queries";

// Step 36: the owner's figures on Home, for a period and a branch: what cash and bank hold, sales,
// profit, and what is owed each way. Each opens the report it comes from, for the same period.

const SELECT = "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-sm";

type Session = Awaited<ReturnType<typeof requireTenant>>;

function Tile({ label, value, note, href, testId, icon: Icon, tile }: { label: string; value: string; note?: string; href: string; testId: string; icon: LucideIcon; tile: string }) {
  return (
    <Link href={href} className="surface rise lift flex min-w-0 flex-col gap-3.5 p-4 hover:border-[#dfe3f0] sm:p-5" data-testid={testId}>
      <span className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-slate-600">{label}</span>
        <span aria-hidden="true" className={`grid size-9 flex-none place-items-center rounded-xl sm:size-[38px] ${tile}`}>
          <Icon className="size-[19px]" />
        </span>
      </span>
      <span className="font-heading text-[19px] leading-none font-extrabold tracking-[-0.02em] [overflow-wrap:anywhere] tabular-nums sm:text-[26px]">{value}</span>
      {note ? <span className="text-[13px] text-muted-foreground">{note}</span> : null}
    </Link>
  );
}

/** The owner's figures, read for the period and branch in the address; this month so far when none is given. */
export async function OwnerFigures({ session, raw }: { session: Session; raw: Record<string, string | string[] | undefined> }) {
  const today = todayIso(new Date());
  const filter = readFilter(raw, { yearStart: `${today.slice(0, 8)}01`, today });
  let read: [Awaited<ReturnType<typeof getOwnerFigures>>, Awaited<ReturnType<typeof listBranches>>];
  try {
    read = await Promise.all([getOwnerFigures(session, filter), listBranches(session)]);
  } catch (error) {
    // The rest of Home stands without them.
    logFailure("owner figures", error);
    return (
      <Card title="The business" className="mb-5">
        <p className="text-sm text-muted-foreground">The figures could not be read just now. Reload the page to try again.</p>
      </Card>
    );
  }
  const [figures, branches] = read;
  const query = filterQuery(filter);
  const signed = (amount: Parameters<typeof formatAmount>[0]) => `${amount.isNegative() ? "less " : ""}${formatAmount(amount.abs())}`;
  return (
    <section aria-labelledby="the-business" className="mb-6 flex flex-col gap-4">
      <div className="rise flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex flex-col gap-1">
          <h2 id="the-business" className="text-[17px] font-bold">
            The business
          </h2>
          <p className="text-sm text-muted-foreground" data-testid="figures-period">
            {formatIsoDate(filter.from)} to {formatIsoDate(filter.to)}
          </p>
        </div>
      {/* A plain form: the period travels in the address, as the reports' does. */}
      <form method="get" className="flex flex-wrap items-end gap-3 [&>div]:w-40">
        <Field label="From" name="from" type="date" defaultValue={filter.from} required />
        <Field label="To" name="to" type="date" defaultValue={filter.to} required />
        {branches.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="branch">Branch</Label>
            <select id="branch" name="branch" defaultValue={filter.branchId ?? ""} className={SELECT}>
              <option value="">Whole company</option>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <Button type="submit" variant="outline">
          Show
        </Button>
      </form>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(200px,1fr))] sm:gap-[18px]">
        <Tile label="Cash and bank" value={formatAmount(figures.cash)} note={`${signed(figures.cashChange)} in the period`} href={`/reports/cash-flow?${query}`} testId="figure-cash" icon={Landmark} tile="bg-accent text-ink" />
        <Tile label="Sales" value={formatAmount(figures.sales)} href={`/reports/profit-and-loss?${query}`} testId="figure-sales" icon={TrendingUp} tile="bg-emerald-50 text-emerald-700" />
        <Tile label={figures.profit.isNegative() ? "Loss" : "Profit"} value={formatAmount(figures.profit.abs())} href={`/reports/profit-and-loss?${query}`} testId="figure-profit" icon={figures.profit.isNegative() ? TrendingDown : PiggyBank} tile={figures.profit.isNegative() ? "bg-rose-50 text-rose-700" : "bg-violet-50 text-violet-700"} />
        <Tile label="Customers owe" value={formatAmount(figures.receivables)} note={`at the end of ${formatIsoDate(filter.to)}`} href={`/reports/balance-sheet?${query}`} testId="figure-receivables" icon={HandCoins} tile="bg-orange-50 text-orange-700" />
        <Tile label="Owed to suppliers" value={formatAmount(figures.payables)} note={`at the end of ${formatIsoDate(filter.to)}`} href={`/reports/balance-sheet?${query}`} testId="figure-payables" icon={ShoppingCart} tile="bg-pink-50 text-pink-700" />
      </div>
    </section>
  );
}
