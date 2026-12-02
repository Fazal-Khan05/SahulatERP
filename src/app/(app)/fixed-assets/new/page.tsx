import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { NewAssetScreen } from "../_parts/screens";

export const metadata: Metadata = { title: "Put an asset on the register" };

export default function Page({ searchParams }: PageProps<"/fixed-assets/new">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <NewAssetScreen searchParams={searchParams} />
    </Suspense>
  );
}
