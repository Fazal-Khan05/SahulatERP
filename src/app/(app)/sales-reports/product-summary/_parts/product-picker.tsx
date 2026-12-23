"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Picker, type Choice } from "../../../sales/_parts/picker";

/**
 * Finds a product by its code or name and opens its summary, keeping `query` (how it is cut up,
 * and the branch). A product chosen from the box opens at once. One the box took by itself as it
 * was left (the only match for what was typed) waits for "Open", so that going on to a date or a
 * button never takes the reader to another page.
 */
export function ProductPicker({ label, query }: { label: string; query: string }) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Choice | null>(null);
  const addressOf = (choice: Choice) => `/sales-reports/product-summary?item=${choice.id}${query ? `&${query}` : ""}`;
  return (
    <div className="flex w-full items-end gap-3 sm:w-auto">
      <div ref={box} className="flex min-w-0 flex-1 flex-col gap-2 sm:w-64 sm:flex-none">
        <Label htmlFor="product">{label}</Label>
        <Picker
          id="product"
          what="items"
          label={label}
          value={picked}
          placeholder="Type a code or name"
          onPick={(choice) => {
            setPicked(choice);
            if (choice && box.current?.contains(document.activeElement)) router.push(addressOf(choice));
          }}
        />
      </div>
      {picked ? (
        <Link href={addressOf(picked)} className={buttonVariants({ variant: "outline" })}>
          Open
        </Link>
      ) : null}
    </div>
  );
}
