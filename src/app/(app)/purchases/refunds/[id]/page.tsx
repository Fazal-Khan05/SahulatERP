import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { RefundScreen } from "../../_parts/refund-screens";

export const metadata: Metadata = { title: "Money back" };

export default function RefundPage({ params }: PageProps<"/purchases/refunds/[id]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <RefundScreen params={params} />
    </Suspense>
  );
}
