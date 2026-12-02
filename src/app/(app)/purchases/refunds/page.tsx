import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { RefundsScreen } from "../_parts/refund-screens";

export const metadata: Metadata = { title: "Money back from suppliers" };

export default function RefundsPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <RefundsScreen />
    </Suspense>
  );
}
