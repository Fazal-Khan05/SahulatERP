import Link from "next/link";

type Props = { productName: string; logoUrl: string | null; href?: string; companyName?: string };

/**
 * The product's name with the company's logo, or a lettered mark when there is no logo, and the
 * company under it. Sits on the dark side menu. The whole block opens Home, but the link is named
 * by the product alone.
 */
export function Brand({ productName, logoUrl, href = "/", companyName }: Props) {
  return (
    <div className="relative flex min-w-0 items-center gap-3 rounded-xl px-2 py-1 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-sidebar-ring">
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- served per session by /branding/logo, not a static asset
        <img
          src={logoUrl}
          alt=""
          data-testid="brand-logo"
          className="h-[38px] w-auto max-w-28 flex-none rounded-xl bg-white object-contain p-1"
        />
      ) : (
        <span
          aria-hidden="true"
          data-testid="brand-mark"
          className="bg-brand grid size-[38px] flex-none place-items-center rounded-xl font-heading text-lg font-extrabold text-white shadow-[0_8px_22px_-8px_var(--brand-from)]"
        >
          {productName.trim().charAt(0).toUpperCase()}
        </span>
      )}
      <div className="flex min-w-0 flex-col">
        <Link
          href={href}
          data-testid="product-name"
          className="truncate font-heading text-[17px] font-extrabold tracking-[-0.01em] text-white outline-none after:absolute after:inset-0"
        >
          {productName}
        </Link>
        {companyName !== undefined ? (
          <span data-testid="company-name" className="truncate text-xs text-slate-400">
            {companyName}
          </span>
        ) : null}
      </div>
    </div>
  );
}
