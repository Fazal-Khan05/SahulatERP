import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { signOutAction } from "@/lib/auth/actions";
import { getTenantSession, requireUser } from "@/lib/auth/session";
import { DEFAULT_PRODUCT_NAME } from "@/modules/tenant/rules";
import { createCompanyAction } from "./actions";

export const metadata: Metadata = { title: "Create your company — SahulatERP" };

export default function CreateCompanyPage() {
  return (
    <main className="app-auth relative isolate flex flex-1 flex-col items-center justify-center gap-6 overflow-hidden px-4 py-10 sm:p-6">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="glow absolute -top-40 -right-32 h-[460px] w-[620px] rounded-full bg-[radial-gradient(closest-side,rgb(129_140_248/0.38),transparent)]" />
        <div className="glow absolute -top-28 left-[8%] h-[360px] w-[460px] rounded-full bg-[radial-gradient(closest-side,rgb(192_132_252/0.28),transparent)] [animation-delay:-6s]" />
      </div>
      <p className="rise flex items-center gap-3 font-heading text-xl font-extrabold tracking-[-0.01em]">
        <span aria-hidden="true" className="bg-brand grid size-[42px] place-items-center rounded-[13px] text-lg text-white shadow-[0_10px_26px_-10px_var(--brand-from)]">
          {DEFAULT_PRODUCT_NAME.charAt(0)}
        </span>
        <span>{DEFAULT_PRODUCT_NAME}</span>
      </p>
      <div className="surface rise flex w-full max-w-[400px] flex-col gap-5 p-7 shadow-[0_30px_60px_-30px_rgb(79_70_229/0.35)] max-sm:p-5">
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
          <CreateCompany />
        </Suspense>
      </div>
    </main>
  );
}

async function CreateCompany() {
  const user = await requireUser();
  const session = await getTenantSession();

  if (!user.canCreateCompany) {
    return (
      <>
        <h1 className="font-heading text-[26px] leading-tight font-extrabold tracking-[-0.02em]">No company yet</h1>
        <p className="text-sm text-muted-foreground">
          {session
            ? "Your account cannot create a company."
            : `${user.email} is not a member of any company yet. Ask the owner who invited you to send the invitation again.`}
        </p>
        {session ? (
          <Link href="/" className="text-sm underline underline-offset-4">
            Back to {session.tenantName}
          </Link>
        ) : null}
        <SignOut />
      </>
    );
  }

  return (
    <>
      <h1 className="font-heading text-[26px] leading-tight font-extrabold tracking-[-0.02em]">Create your company</h1>
      <p className="text-sm text-muted-foreground">
        You will be its owner. Branches, people and everything else come after.
      </p>
      <ActionForm action={createCompanyAction} submitLabel="Create company">
        <Field label="Company name" name="name" required minLength={2} maxLength={120} autoFocus />
      </ActionForm>
      {session ? (
        <Link href="/" className="text-sm text-muted-foreground underline underline-offset-4">
          Back to {session.tenantName}
        </Link>
      ) : (
        <SignOut />
      )}
    </>
  );
}

function SignOut() {
  return <ActionForm action={signOutAction} submitLabel="Sign out" compact />;
}
