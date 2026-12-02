import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { DepreciationScreen } from "../_parts/screens";

export const metadata: Metadata = { title: "Depreciation" };

export default function Page() {
  return (
    <Suspense fallback={<PageLoading />}>
      <DepreciationScreen />
    </Suspense>
  );
}
