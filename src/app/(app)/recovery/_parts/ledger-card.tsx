import Link from "next/link";
import { Field } from "@/components/field";
import { Card } from "@/components/page-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import type { TenantSession } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { getLedgerPeriods } from "@/modules/recovery/queries";
import { seesWholeBalance } from "@/modules/recovery/rules";

/** The customer's ledger as a PDF, from the customer's own page: today, this month, this year, or between two dates. Nothing for someone who may not hand out what a customer owes. */
export async function LedgerCard({ session, customerId }: { session: TenantSession; customerId: string }) {
  if (!session.modules.collections || !seesWholeBalance(session)) return null;
  const today = todayIso(new Date());
  const periods = await getLedgerPeriods(session, today);
  const month = periods[1];
  const pdf = `/print/statement/${customerId}/pdf`;
  return (
    <Card title="Customer ledger">
      <p className="mb-3 text-sm text-muted-foreground">A PDF on your letterhead: the balance brought forward, every invoice and payment, and the closing balance.</p>
      <div className="flex flex-wrap gap-2">
        {periods.map(({ label, from, to }) => (
          <a key={label} href={`${pdf}?${new URLSearchParams({ from, to })}`} className={buttonVariants({ variant: "outline" })}>
            {label}
          </a>
        ))}
        <Link href={`/recovery/statements?customer=${customerId}`} className={buttonVariants({ variant: "ghost" })}>
          See it on screen
        </Link>
      </div>
      <form key={today} method="get" action={pdf} aria-label="Ledger between two dates" className="mt-4 flex flex-wrap items-end gap-3">
        <Field id="ledger-from" label="From" name="from" type="date" defaultValue={month.from} required />
        <Field id="ledger-to" label="To" name="to" type="date" defaultValue={month.to} required />
        <Button type="submit" variant="outline">
          Download PDF
        </Button>
      </form>
    </Card>
  );
}
