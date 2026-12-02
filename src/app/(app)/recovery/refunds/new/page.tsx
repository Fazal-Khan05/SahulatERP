import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { NewRefundScreen } from "../../_parts/money-back";

export const metadata: Metadata = { title: "Pay money back" };

export default function Page({ searchParams }: PageProps<"/recovery/refunds/new">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <NewRefundScreen searchParams={searchParams} />
    </Suspense>
  );
}
