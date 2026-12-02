import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { WriteOffsScreen } from "../_parts/money-back";

export const metadata: Metadata = { title: "Bad debts written off" };

export default function Page() {
  return (
    <Suspense fallback={<PageLoading />}>
      <WriteOffsScreen />
    </Suspense>
  );
}
