import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { NewBranchTransferScreen } from "../../../_parts/branch-screens";

export const metadata: Metadata = { title: "Send to another branch" };

export default function NewBranchTransferPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <NewBranchTransferScreen />
    </Suspense>
  );
}
