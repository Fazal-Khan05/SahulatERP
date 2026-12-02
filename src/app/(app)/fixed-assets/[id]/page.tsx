import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { AssetScreen } from "../_parts/screens";

export const metadata: Metadata = { title: "Fixed asset" };

export default function Page({ params }: PageProps<"/fixed-assets/[id]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <AssetScreen params={params} />
    </Suspense>
  );
}
