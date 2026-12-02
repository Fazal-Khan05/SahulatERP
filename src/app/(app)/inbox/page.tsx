import { ChevronRight, Inbox } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { requireTenant } from "@/lib/auth/session";
import { waiting as moneyWaiting } from "./_sources/money";
import { waiting as sellingWaiting } from "./_sources/selling";
import { waiting as stockWaiting } from "./_sources/stock";

export const metadata: Metadata = { title: "Needs attention" };

// The one list of things waiting on this person. It fills in as the modules that put work into
// it are built. Each of the three tracks adds its own work in its own file in ./_sources; this
// page only puts the three lists together, in that order.
const SOURCES = [sellingWaiting, stockWaiting, moneyWaiting];

export default function InboxPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <InboxList />
    </Suspense>
  );
}

async function InboxList() {
  const session = await requireTenant();
  const items = (await Promise.all(SOURCES.map((source) => source(session)))).flat();
  return (
    <>
      <PageHead title="Needs attention" sub="Everything that is waiting on you, in one list." />
      <Card>
        {items.length === 0 ? (
          <Empty>Nothing needs your attention.</Empty>
        ) : (
          <ul aria-label="Waiting on you" className="flex flex-col gap-2 text-sm">
            {items.map((item) => (
              <li
                key={item.key}
                className="relative flex items-center gap-3.5 rounded-[14px] border border-[#f1f3f8] p-3 transition-colors duration-150 hover:border-[#e0e7ff] hover:bg-[#f8faff]"
              >
                <span aria-hidden="true" className="grid size-10 flex-none place-items-center rounded-xl bg-accent text-ink">
                  <Inbox className="size-[19px]" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {/* The whole row opens the screen, but the link is named by its words alone. */}
                  <Link href={item.href} className="font-semibold text-foreground outline-none after:absolute after:inset-0 after:rounded-[14px] focus-visible:underline">
                    {item.title}
                  </Link>
                  <span className="text-[13px] text-muted-foreground">{item.detail}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 flex-none text-slate-400" />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
