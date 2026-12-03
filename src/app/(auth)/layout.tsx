import { shownVersion } from "@/lib/version";
import { DEFAULT_PRODUCT_NAME } from "@/modules/tenant/rules";

export default function AuthLayout({ children }: LayoutProps<"/">) {
  // The version a member reads (package.json). The exact build is kept as the line's tooltip, for
  // whoever looks after the site: Vercel sets VERCEL_GIT_COMMIT_SHA at build time; local builds have none.
  const commit = process.env.VERCEL_GIT_COMMIT_SHA ?? "local";
  return (
    <main className="app-auth relative isolate flex flex-1 flex-col items-center justify-center gap-6 overflow-hidden px-4 py-10 sm:p-6">
      {/* The soft lights behind the card. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="glow absolute -top-40 -right-32 h-[460px] w-[620px] rounded-full bg-[radial-gradient(closest-side,rgb(129_140_248/0.38),transparent)]" />
        <div className="glow absolute -top-28 left-[8%] h-[360px] w-[460px] rounded-full bg-[radial-gradient(closest-side,rgb(192_132_252/0.28),transparent)] [animation-delay:-6s]" />
        <div className="glow absolute -bottom-40 left-1/3 h-[360px] w-[520px] rounded-full bg-[radial-gradient(closest-side,rgb(129_140_248/0.18),transparent)] [animation-delay:-3s]" />
      </div>
      <p className="rise flex items-center gap-3 font-heading text-xl font-extrabold tracking-[-0.01em]">
        <span
          aria-hidden="true"
          className="bg-brand grid size-[42px] place-items-center rounded-[13px] text-lg text-white shadow-[0_10px_26px_-10px_var(--brand-from)]"
        >
          {DEFAULT_PRODUCT_NAME.charAt(0)}
        </span>
        <span>{DEFAULT_PRODUCT_NAME}</span>
      </p>
      <div className="rise w-full max-w-[400px] rounded-[20px] bg-[linear-gradient(135deg,var(--brand-from),var(--brand-to))] p-[1.5px] shadow-[0_30px_60px_-30px_rgb(79_70_229/0.45)]">
        <div className="rounded-[19px] bg-card p-7 max-sm:p-5">{children}</div>
      </div>
      <p className="text-xs text-muted-foreground" title={`Build ${commit.slice(0, 7)}`} data-testid="version">
        Version {shownVersion()}
      </p>
    </main>
  );
}
