import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { CategoriesScreen } from "../_parts/screens";

export const metadata: Metadata = { title: "Asset categories" };

export default function Page() {
  return (
    <Suspense fallback={<PageLoading />}>
      <CategoriesScreen />
    </Suspense>
  );
}
