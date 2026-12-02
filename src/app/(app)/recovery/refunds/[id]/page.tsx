import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { RefundScreen } from "../../_parts/money-back";

export const metadata: Metadata = { title: "Refund" };

export default function Page({ params }: PageProps<"/recovery/refunds/[id]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <RefundScreen params={params} />
    </Suspense>
  );
}
