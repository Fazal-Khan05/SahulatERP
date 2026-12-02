import { Bell, LogOut, Search, UserRound, Building2 } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Brand } from "@/components/shell/brand";
import { NavIcon } from "@/components/shell/nav-icons";
import { RailLink, RailSoon } from "@/components/shell/nav-link";
import { ShellFrame } from "@/components/shell/shell-frame";
import { signOutAction } from "@/lib/auth/actions";
import { requireTenant } from "@/lib/auth/session";
import { ROLE_LABELS, can, navFor } from "@/modules/tenant/rules";
import { switchTenantAction } from "./actions";

// The frame every signed-in screen sits in: a dark side menu with the product, the company, that
// role's menu and the person's account, and a top bar with search, the company switch and what
// needs attention. On a phone the side menu is a drawer (ShellFrame).
export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <ShellFrame
      side={
        // A quiet placeholder, not the default name: a company that renamed the product must never
        // see the old name flash by while its own is on the way.
        <Suspense fallback={<span aria-hidden="true" className="mx-2 h-[38px] w-40 rounded-xl bg-white/10" />}>
          <Side />
        </Suspense>
      }
      top={
        <Suspense fallback={<span aria-hidden="true" className="h-11 flex-1 rounded-xl bg-card/70" />}>
          <TopBar />
        </Suspense>
      }
    >
      {children}
    </ShellFrame>
  );
}

function initialsOf(email: string): string {
  return email.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase();
}

async function Side() {
  const session = await requireTenant();
  return (
    <>
      <Brand productName={session.branding.productName} logoUrl={session.branding.logoUrl} companyName={session.tenantName} />
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {navFor(session.role, session.modules).map((entry) =>
          entry.href ? (
            <RailLink key={entry.label} href={entry.href} icon={<NavIcon label={entry.label} />}>
              {entry.label}
            </RailLink>
          ) : (
            <RailSoon key={entry.label} icon={<NavIcon label={entry.label} />}>
              {entry.label}
            </RailSoon>
          ),
        )}
      </nav>
      <div className="mt-auto flex flex-none flex-col gap-2.5 rounded-2xl border border-sidebar-border bg-white/[0.05] p-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="bg-brand grid size-9 flex-none place-items-center rounded-[10px] text-[13px] font-bold text-white">
            {initialsOf(session.email)}
          </span>
          <span className="min-w-0 text-[13px] leading-tight">
            <span className="block truncate font-semibold text-white">{session.email}</span>
            <span className="block text-xs text-slate-400">{ROLE_LABELS[session.role]}</span>
          </span>
        </div>
        <div className="flex flex-wrap gap-x-1 gap-y-0.5 text-[13px]">
          <Link href="/account" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-slate-300 transition-colors hover:bg-white/[0.07] hover:text-white">
            <UserRound aria-hidden="true" className="size-4" />
            Your account
          </Link>
          {session.canCreateCompany ? (
            <Link href="/create-company" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-slate-300 transition-colors hover:bg-white/[0.07] hover:text-white">
              <Building2 aria-hidden="true" className="size-4" />
              New company
            </Link>
          ) : null}
        </div>
        <ActionForm
          action={signOutAction}
          submitLabel="Sign out"
          compact
          buttonClassName="h-9 w-full justify-center gap-2 rounded-lg border-white/15 bg-white/[0.06] text-[13px] font-semibold text-white hover:bg-white/[0.12] hover:text-white"
          buttonIcon={<LogOut aria-hidden="true" className="size-4" />}
        />
      </div>
    </>
  );
}

async function TopBar() {
  const session = await requireTenant();
  // Search finds sales documents by number or customer: the one list every role that sells can search.
  const canSearch = session.modules.sales && can(session.role, "sales.read");
  return (
    <>
      {/* On a phone the side menu is folded away, so the product shows here (without its test ids). */}
      <span className="flex min-w-0 items-center gap-2 font-heading text-base font-extrabold tracking-tight min-[921px]:hidden">
        <span aria-hidden="true" className="bg-brand grid size-8 flex-none place-items-center rounded-[10px] text-sm text-white">
          {session.branding.productName.trim().charAt(0).toUpperCase()}
        </span>
        <span className="truncate max-[380px]:sr-only">{session.branding.productName}</span>
      </span>
      {canSearch ? (
        <form
          action="/sales"
          role="search"
          className="order-last flex h-11 w-full items-center gap-2.5 rounded-xl border border-[#e5e7f0] bg-white/85 px-3.5 text-muted-foreground backdrop-blur-md transition-[border-color,box-shadow] duration-200 focus-within:border-[#818cf8] focus-within:shadow-[0_0_0_4px_rgb(99_102_241/0.15)] sm:order-none sm:w-auto sm:flex-1 sm:basis-64"
        >
          <input type="hidden" name="kind" value="all" />
          <Search aria-hidden="true" className="size-[18px] flex-none" />
          <input
            type="search"
            name="q"
            aria-label="Search"
            placeholder="Search invoices, orders and customers…"
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:shadow-none"
          />
        </form>
      ) : (
        <span className="flex-1" />
      )}
      <div className="ml-auto flex items-center gap-2.5">
        {session.memberships.length > 1 ? (
          <ActionForm action={switchTenantAction} submitLabel="Switch" compact buttonClassName="h-11 rounded-xl px-3.5">
            <label htmlFor="tenantId" className="sr-only">
              Company
            </label>
            <select
              id="tenantId"
              name="tenantId"
              defaultValue={session.tenantId}
              className="h-11 max-w-44 rounded-xl border border-[#e5e7f0] bg-card px-3 text-sm font-medium"
            >
              {session.memberships.map((m) => (
                <option key={m.tenantId} value={m.tenantId}>
                  {m.tenantName}
                </option>
              ))}
            </select>
          </ActionForm>
        ) : null}
        <Link
          href="/inbox"
          aria-label="Needs attention"
          title="Needs attention"
          className="grid size-11 flex-none place-items-center rounded-xl border border-[#e5e7f0] bg-card text-slate-700 shadow-xs transition-colors hover:border-[#c7d2fe] hover:text-ink"
        >
          <Bell aria-hidden="true" className="size-[19px]" />
        </Link>
        <span className="flex h-11 flex-none items-center gap-2.5 rounded-xl border border-[#e5e7f0] bg-card pr-3 pl-1.5 shadow-xs max-sm:pr-1.5">
          <span aria-hidden="true" className="bg-brand grid size-8 place-items-center rounded-[10px] text-[13px] font-bold text-white">
            {initialsOf(session.email)}
          </span>
          <span className="text-sm font-semibold max-sm:sr-only">{ROLE_LABELS[session.role]}</span>
        </span>
      </div>
    </>
  );
}
