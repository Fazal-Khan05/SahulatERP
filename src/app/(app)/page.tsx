import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { Card } from "@/components/page-parts";
import { requireTenant } from "@/lib/auth/session";
import { formatDay } from "@/lib/format";
import { buttonVariants } from "@/components/ui/button";
import { getCompanySetup } from "@/modules/setup/queries";
import { ROLE_LABELS, can } from "@/modules/tenant/rules";
import { NeedsAttention } from "./_home/needs-attention";
import { OwnerFigures } from "./_home/owner-figures";

export const metadata: Metadata = { title: "Home" };

// Each role's home fills in as its modules are built: who you are, where you are, and what is
// waiting on you. The owner's also has the business's figures for a period (Step 36).
export default function HomePage({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <Home searchParams={searchParams} />
    </Suspense>
  );
}

async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, raw] = await Promise.all([requireTenant(), searchParams]);
  const setup = await getCompanySetup(session);
  const canInvoice = setup !== null && session.modules.sales && can(session.role, "sales.read") && can(session.role, "sales.manage");
  return (
    <>
      <div className="rise mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm text-muted-foreground">{formatDay(new Date())}</p>
          <h1 className="font-heading text-[34px] leading-tight font-extrabold tracking-[-0.02em] max-sm:text-[28px]">Home</h1>
          <p className="text-[15px] text-slate-600">
            Signed in as {session.email}, {ROLE_LABELS[session.role]} at {session.tenantName}.
          </p>
        </div>
        {canInvoice ? (
          <Link href="/sales/new-invoice" className={buttonVariants()}>
            <Plus aria-hidden="true" strokeWidth={2.4} />
            New invoice
          </Link>
        ) : null}
      </div>
      {setup === null ? (
        <Card title="Finish setting up" className="mb-6">
          {can(session.role, "setup.complete") ? (
            <>
              <p className="mb-3 text-sm text-muted-foreground">A few questions about {session.tenantName}, asked once: sales tax, currency, fiscal year and what the company will use.</p>
              <Link href="/setup" className={buttonVariants()}>
                Set up {session.tenantName}
              </Link>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">The owner has not finished setting up {session.tenantName} yet.</p>
          )}
        </Card>
      ) : null}
      {setup !== null && session.role === "owner" && can(session.role, "report.read") ? (
        // Its own wait: Home shows at once, and the figures follow when the books are read.
        <Suspense
          fallback={
            <Card title="The business" className="mb-6">
              <p className="text-sm text-muted-foreground">Reading the books…</p>
            </Card>
          }
        >
          <OwnerFigures session={session} raw={raw} />
        </Suspense>
      ) : null}
      <Suspense
        fallback={
          <Card title="Approvals and alerts">
            <p className="text-sm text-muted-foreground">Reading what is waiting…</p>
          </Card>
        }
      >
        <NeedsAttention session={session} />
      </Suspense>
    </>
  );
}
