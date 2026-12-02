import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { RegisterReportScreen } from "../_parts/screens";

export const metadata: Metadata = { title: "Fixed asset register" };

export default function Page({ searchParams }: PageProps<"/fixed-assets/register">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <RegisterReportScreen searchParams={searchParams} />
    </Suspense>
  );
}
