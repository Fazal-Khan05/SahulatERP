import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { WriteOffScreen } from "../../_parts/money-back";

export const metadata: Metadata = { title: "Write-off" };

export default function Page({ params }: PageProps<"/recovery/write-offs/[id]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <WriteOffScreen params={params} />
    </Suspense>
  );
}
