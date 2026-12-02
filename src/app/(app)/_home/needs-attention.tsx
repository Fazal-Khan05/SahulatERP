import Link from "next/link";
import { Card, Empty } from "@/components/page-parts";
import type { TenantSession } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { getAlertLines } from "@/modules/alerts/queries";
import type { AlertLine } from "@/modules/alerts/rules";

// Home's "Needs attention": what waits on this person, each line with a count and a link. Read
// from the books each time, nothing stored; the same list that "Open the list" leads to is the
// inbox, which also holds the things to approve or post.
export async function NeedsAttention({ session }: { session: TenantSession }) {
  let lines: AlertLine[] | null = null;
  try {
    lines = await getAlertLines(session, session.modules, todayIso(new Date()));
  } catch {
    // Home still opens when the counts cannot be read; the inbox has the same work.
    lines = null;
  }
  return (
    <Card title="Needs attention">
      {lines === null ? (
        <Empty>The list could not be read just now. Try again, or open the full list.</Empty>
      ) : lines.length === 0 ? (
        <Empty>Nothing needs your attention.</Empty>
      ) : (
        <ul aria-label="Needs attention" className="divide-y text-sm">
          {lines.map((line) => (
            <li key={line.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2.5" data-testid={`alert-${line.key}`}>
              <span className={`inline-flex min-w-7 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold tabular-nums ${line.urgent ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground"}`} data-testid="alert-count">
                {line.count}
              </span>
              <Link href={line.href} className="font-medium underline-offset-4 hover:underline">
                {line.title}
              </Link>
              <span className="text-muted-foreground">{line.detail}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-center text-sm">
        <Link href="/inbox" className="font-semibold text-primary hover:underline">
          Open the list
        </Link>
      </p>
    </Card>
  );
}
