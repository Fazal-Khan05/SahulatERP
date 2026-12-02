import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { NewWriteOffScreen } from "../../_parts/money-back";

export const metadata: Metadata = { title: "Write off a bad debt" };

export default function Page({ searchParams }: PageProps<"/recovery/write-offs/new">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <NewWriteOffScreen searchParams={searchParams} />
    </Suspense>
  );
}
