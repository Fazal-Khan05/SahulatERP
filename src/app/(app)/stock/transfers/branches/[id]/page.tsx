import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { BranchTransferScreen } from "../../../_parts/branch-screens";

export const metadata: Metadata = { title: "Transfer between branches" };

export default function BranchTransferPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageLoading />}>
      <BranchTransferScreen params={params} />
    </Suspense>
  );
}
