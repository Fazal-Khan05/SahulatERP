import type { Metadata } from "next";
import { Suspense } from "react";
import { PageLoading } from "@/components/page-loading";
import { withTenant } from "@/db";
import { requireTenant } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { getLetterhead } from "@/modules/letterhead/queries";
import { getCompanySetup } from "@/modules/setup/queries";
import { selectSalesTaxTables } from "@/modules/tax/queries";
import { taxRateOn } from "@/modules/tax/rules";
import { can } from "@/modules/tenant/rules";
import { PrintingForm } from "./printing-form";

export const metadata: Metadata = { title: "Printing" };

export default function PrintingSettingsPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Printing />
    </Suspense>
  );
}

async function Printing() {
  const session = await requireTenant();
  if (!can(session.role, "settings.read")) {
    return <p className="text-muted-foreground">Only an owner or an auditor can open these settings.</p>;
  }
  const [{ letterhead, settings }, setup, tax] = await Promise.all([getLetterhead(session), getCompanySetup(session), withTenant(session.userId, session.tenantId, (tx) => selectSalesTaxTables(tx, session.tenantId))]);
  // The sample is taxed as the company's own invoices are: at the standard rate in force today, if it charges sales tax.
  const rate = setup?.salesTaxRegistered && tax.standardCategory ? taxRateOn(tax.rates, tax.standardCategory.id, todayIso(new Date())) : null;
  return <PrintingForm letterhead={letterhead} saved={settings} logoUrl={session.branding.logoUrl} taxRate={rate?.rate.toFixed() ?? null} mayEdit={can(session.role, "branding.update")} />;
}
