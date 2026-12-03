"use client";

import { Menu, X } from "lucide-react";
import { useEffect, useState } from "react";

type Props = {
  /** The dark side menu's content: brand, menu, account. */
  side: React.ReactNode;
  /** The top bar's content, after the menu button. */
  top: React.ReactNode;
  children: React.ReactNode;
};

/**
 * The frame every signed-in screen sits in. On a wide screen the side menu stands at the left; on a
 * narrow one it is a drawer opened from the top bar, and closes again when an entry is chosen,
 * when the page behind it is tapped, or on Escape. There is one menu either way, never a copy.
 */
export function ShellFrame({ side, top, children }: Props) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="flex min-h-svh flex-1">
      {open ? (
        <div
          aria-hidden="true"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[2px] animate-in fade-in-0 duration-200 min-[921px]:hidden"
        />
      ) : null}
      <aside
        id="app-menu"
        data-open={open}
        // A chosen entry closes the drawer; on a wide screen there is nothing to close.
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a")) setOpen(false);
        }}
        className="app-side invisible fixed inset-y-0 left-0 z-50 flex w-[272px] max-w-[85vw] -translate-x-full flex-col gap-5 overflow-y-auto bg-[linear-gradient(180deg,#0b1020_0%,#141b34_100%)] px-4 py-5 text-sidebar-foreground transition-[transform,visibility] duration-250 ease-out data-[open=true]:visible data-[open=true]:translate-x-0 motion-reduce:transition-none min-[921px]:visible min-[921px]:sticky min-[921px]:top-0 min-[921px]:h-svh min-[921px]:w-[248px] min-[921px]:max-w-none min-[921px]:flex-none min-[921px]:translate-x-0"
      >
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close the menu"
          className="absolute top-4 right-3 grid size-9 place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white min-[921px]:hidden"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
        {side}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-top relative z-10 flex flex-wrap items-center gap-2.5 px-4 pt-4 pb-1 sm:gap-3 min-[921px]:px-8 min-[921px]:pt-[22px]">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open the menu"
            aria-expanded={open}
            aria-controls="app-menu"
            className="grid size-11 flex-none place-items-center rounded-xl border bg-card text-slate-700 shadow-xs hover:bg-muted min-[921px]:hidden"
          >
            <Menu aria-hidden="true" className="size-5" />
          </button>
          {top}
        </header>
        <main className="app-main relative isolate min-w-0 flex-1 px-4 pt-5 pb-12 min-[921px]:px-8 min-[921px]:pt-6 min-[921px]:pb-14">
          {/* The soft lights behind the top of the page. */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 -top-24 -z-10 h-[460px] overflow-hidden">
            <div className="glow absolute -top-[120px] -right-[120px] h-[420px] w-[560px] rounded-full bg-[radial-gradient(closest-side,rgb(129_140_248/0.32),transparent)]" />
            <div className="glow absolute -top-[90px] left-[18%] h-[320px] w-[420px] rounded-full bg-[radial-gradient(closest-side,rgb(192_132_252/0.22),transparent)] [animation-delay:-6s]" />
          </div>
          {children}
        </main>
      </div>
    </div>
  );
}
