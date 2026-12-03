"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

function isHere(pathname: string, href: string, exact: boolean): boolean {
  return exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

const railItem =
  "flex flex-none items-center gap-3 rounded-xl px-3 py-2 text-[14px] whitespace-nowrap outline-none transition-[background-color,color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-sidebar-ring";

/** An entry in the side menu; marks itself when its screen is open. */
export function RailLink({ href, icon, children }: { href: string; icon?: React.ReactNode; children: React.ReactNode }) {
  const here = isHere(usePathname(), href, href === "/");
  return (
    <Link
      href={href}
      aria-current={here ? "page" : undefined}
      className={cn(
        railItem,
        here
          ? "bg-brand font-semibold text-white shadow-[0_10px_24px_-12px_var(--brand-from)]"
          : "font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white",
      )}
    >
      {icon}
      {children}
    </Link>
  );
}

/** A side-menu entry whose screen is not built yet: visible, so the menu is honest, but not a link. */
export function RailSoon({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span aria-disabled="true" title="Not built yet" className={cn(railItem, "cursor-default font-medium text-slate-400 opacity-70")}>
      {icon}
      {children}
    </span>
  );
}

/** A tab in the settings area. */
export function TabLink({ href, exact = false, children }: { href: string; exact?: boolean; children: React.ReactNode }) {
  const here = isHere(usePathname(), href, exact);
  return (
    <Link
      href={href}
      aria-current={here ? "page" : undefined}
      className={cn(
        "flex-none rounded-[10px] px-3.5 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-200",
        here ? "bg-card font-semibold text-ink shadow-[0_1px_3px_rgb(15_23_42/0.1)]" : "text-muted-foreground hover:bg-white/70 hover:text-foreground",
      )}
    >
      {children}
    </Link>
  );
}
