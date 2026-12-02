import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { PeriodCloseScreen } from "./_parts/screen";

export const metadata: Metadata = { title: "Period close" };

export default function Page({ searchParams }: PageProps<"/period-close">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <PeriodCloseScreen searchParams={searchParams} />
    </Suspense>
  );
}
