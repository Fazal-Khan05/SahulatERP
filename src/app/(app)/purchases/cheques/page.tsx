import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { ChequesScreen } from "../_parts/cheque-screens";

export const metadata: Metadata = { title: "Cheques issued" };

export default function ChequesPage({ searchParams }: PageProps<"/purchases/cheques">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <ChequesScreen searchParams={searchParams} />
    </Suspense>
  );
}
