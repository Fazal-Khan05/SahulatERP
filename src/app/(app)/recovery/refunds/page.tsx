import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { RefundsScreen } from "../_parts/money-back";

export const metadata: Metadata = { title: "Refunds to customers" };

export default function Page() {
  return (
    <Suspense fallback={<PageLoading />}>
      <RefundsScreen />
    </Suspense>
  );
}
