import { Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

/** The title of a screen, with an optional line under it. */
export function PageHead({ title, sub }: { title: string; sub?: React.ReactNode }) {
  return (
    <div className="rise mb-6">
      <h1 className="font-heading text-[30px] leading-tight font-extrabold tracking-[-0.02em] max-sm:text-[25px]">{title}</h1>
      {sub ? <p className="mt-1.5 max-w-3xl text-[15px] text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

/** A white card on the pale page; it comes up into place when the page opens. */
export function Card({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("surface rise", className)}>
      {title ? <h2 className="px-[22px] pt-5 pb-1 text-[17px] leading-snug font-bold max-sm:px-4">{title}</h2> : null}
      <div className={cn("px-[22px] pb-5 max-sm:px-4", title ? "pt-3" : "pt-5")}>{children}</div>
    </section>
  );
}

/** What a list shows when it has nothing in it. */
export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
      <span aria-hidden="true" className="grid size-12 place-items-center rounded-2xl bg-accent text-ink">
        <Inbox className="size-[22px]" />
      </span>
      <p className="max-w-md text-muted-foreground">{children}</p>
    </div>
  );
}

/** The colours of a status pill: done is green, waiting is indigo, held back is amber, broken or cancelled is rose. */
export const PILL = {
  good: "bg-emerald-50 text-emerald-700",
  waiting: "bg-accent text-accent-foreground",
  warn: "bg-amber-50 text-amber-800",
  bad: "bg-rose-50 text-rose-700",
  quiet: "bg-muted text-muted-foreground",
} as const;
