import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { NewRefundScreen } from "../../_parts/refund-screens";

export const metadata: Metadata = { title: "New money back" };

export default function NewRefundPage({ searchParams }: PageProps<"/purchases/refunds/new">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <NewRefundScreen searchParams={searchParams} />
    </Suspense>
  );
}
