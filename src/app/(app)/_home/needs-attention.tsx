import {
  Banknote,
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  FilePen,
  HandCoins,
  type LucideIcon,
  Package,
  ReceiptText,
  ShoppingCart,
} from "lucide-react";
import Link from "next/link";
import { Card, Empty } from "@/components/page-parts";
import type { TenantSession } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { getAlertLines } from "@/modules/alerts/queries";
import type { AlertKey, AlertLine } from "@/modules/alerts/rules";

// The picture and colour of each line; a line that is late or broken is always rose.
const LOOK: Record<AlertKey, { icon: LucideIcon; tile: string }> = {
  overdue: { icon: HandCoins, tile: "bg-orange-50 text-orange-700" },
  promises: { icon: CalendarClock, tile: "bg-green-50 text-green-700" },
  cheques: { icon: Banknote, tile: "bg-accent text-ink" },
  orders: { icon: ReceiptText, tile: "bg-accent text-ink" },
  bills: { icon: ShoppingCart, tile: "bg-pink-50 text-pink-700" },
  reorder: { icon: Package, tile: "bg-orange-50 text-orange-700" },
  "draft-invoices": { icon: FilePen, tile: "bg-cyan-50 text-cyan-700" },
  "draft-bills": { icon: FilePen, tile: "bg-cyan-50 text-cyan-700" },
  "draft-counts": { icon: ClipboardCheck, tile: "bg-cyan-50 text-cyan-700" },
};

// Home's "Approvals and alerts": what waits on this person, each line with a count and a link. Read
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
  const urgent = lines?.some((line) => line.urgent) ?? false;
  return (
    <Card title="Approvals and alerts">
      {lines !== null && lines.length > 0 ? (
        <span
          className={`absolute top-5 right-[22px] inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold max-sm:right-4 ${urgent ? "bg-rose-50 text-rose-700" : "bg-accent text-ink"}`}
        >
          <span aria-hidden="true" className={`size-[7px] rounded-full ${urgent ? "pulse-dot bg-rose-500" : "bg-primary"}`} />
          {lines.length} waiting
        </span>
      ) : null}
      {lines === null ? (
        <Empty>The list could not be read just now. Try again, or open the full list.</Empty>
      ) : lines.length === 0 ? (
        <Empty>Nothing needs your attention.</Empty>
      ) : (
        <ul aria-label="Approvals and alerts" className="flex flex-col gap-2 text-sm">
          {lines.map((line) => {
            const look = LOOK[line.key];
            const Icon = look?.icon ?? ReceiptText;
            return (
              <li
                key={line.key}
                className="relative flex items-center gap-3.5 rounded-[14px] border border-[#f1f3f8] p-3 transition-colors duration-150 hover:border-[#e0e7ff] hover:bg-[#f8faff]"
                data-testid={`alert-${line.key}`}
              >
                <span
                  aria-hidden="true"
                  className={`grid size-10 flex-none place-items-center rounded-xl ${line.urgent ? "bg-rose-50 text-rose-700" : (look?.tile ?? "bg-accent text-ink")}`}
                >
                  <Icon className="size-[19px]" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={`inline-flex min-w-6 justify-center rounded-full px-1.5 py-px text-xs font-bold tabular-nums ${line.urgent ? "bg-rose-50 text-rose-700" : "bg-muted text-foreground"}`}
                      data-testid="alert-count"
                    >
                      {line.count}
                    </span>
                    {/* The whole row opens the screen, but the link is named by its words alone. */}
                    <Link href={line.href} className="font-semibold text-foreground outline-none after:absolute after:inset-0 after:rounded-[14px] focus-visible:underline">
                      {line.title}
                    </Link>
                  </span>
                  <span className="text-[13px] text-muted-foreground">{line.detail}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 flex-none text-slate-400" />
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-4 text-center text-sm">
        <Link href="/inbox" className="font-semibold text-primary hover:underline">
          Open the list
        </Link>
      </p>
    </Card>
  );
}
