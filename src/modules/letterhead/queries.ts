import "server-only";
import { cache } from "react";
import { eq, sql } from "drizzle-orm";
import { withTenant } from "@/db";
import { companySetup } from "@/modules/setup/schema";
import { getLogo, type Branding } from "@/modules/tenant/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { DEFAULT_PRINT_SETTINGS, accentOf, isTemplate, type Letterhead, type PrintSettings } from "./rules";
import { printSettings } from "./schema";

// What a company prints on its documents. Every member may read it: whoever may print a document
// prints the letterhead with it. Which documents they may print is asked where they are read.

/** Who is printing, and for which company: a signed-in session has all of it. */
export type PrintSession = Pick<TenantContext, "userId" | "tenantId"> & { tenantName: string; branding: Branding };

/** The second picture's address. It names the company and the version, like the logo's (modules/tenant/queries.ts). */
const pictureUrl = (tenantId: string, updatedAt: Date) => `/branding/picture?t=${tenantId}&v=${updatedAt.getTime()}`;

/** The details and the look, with the company's tax numbers, in one trip. Read once per request. */
const load = cache(async (userId: string, tenantId: string): Promise<{ settings: PrintSettings; ntn: string | null; strn: string | null }> =>
  withTenant(userId, tenantId, async (tx) => {
    const [[row], [setup]] = await Promise.all([
      tx
        .select({
          address: printSettings.address,
          phones: printSettings.phones,
          email: printSettings.email,
          website: printSettings.website,
          licenceNumber: printSettings.licenceNumber,
          bankDetails: printSettings.bankDetails,
          terms: printSettings.terms,
          signatures: printSettings.signatures,
          template: printSettings.template,
          accent: printSettings.accent,
          logoAccent: printSettings.logoAccent,
          showPreviousBalance: printSettings.showPreviousBalance,
          hasPicture: sql<boolean>`${printSettings.picture} is not null`,
          updatedAt: printSettings.updatedAt,
        })
        .from(printSettings)
        .where(eq(printSettings.tenantId, tenantId)),
      tx.select({ ntn: companySetup.ntn, strn: companySetup.strn }).from(companySetup).where(eq(companySetup.tenantId, tenantId)),
    ]);
    const numbers = { ntn: setup?.ntn ?? null, strn: setup?.strn ?? null };
    if (!row) return { settings: DEFAULT_PRINT_SETTINGS, ...numbers };
    const { hasPicture, updatedAt, template, ...rest } = row;
    return { settings: { ...rest, template: isTemplate(template) ? template : DEFAULT_PRINT_SETTINGS.template, pictureUrl: hasPicture ? pictureUrl(tenantId, updatedAt) : null }, ...numbers };
  }),
);

export async function getPrintSettings(ctx: Pick<TenantContext, "userId" | "tenantId">): Promise<PrintSettings> {
  return (await load(ctx.userId, ctx.tenantId)).settings;
}

/** The letterhead of every printed page and PDF, with the settings it was made from. */
export async function getLetterhead(session: PrintSession): Promise<{ letterhead: Letterhead; settings: PrintSettings }> {
  const { settings, ntn, strn } = await load(session.userId, session.tenantId);
  return {
    settings,
    letterhead: {
      companyName: session.tenantName,
      productName: session.branding.productName,
      address: settings.address,
      phones: settings.phones,
      email: settings.email,
      website: settings.website,
      licenceNumber: settings.licenceNumber,
      ntn,
      strn,
      template: settings.template,
      accent: accentOf(settings),
    },
  };
}

export type PictureBytes = { bytes: Uint8Array; contentType: string };
/** The pictures themselves, for a PDF; a page names them by address instead. */
export type LetterheadPictures = { logo: PictureBytes | null; picture: PictureBytes | null };

/** The second picture of a company's header. Row-level security returns nothing unless the user is an active member of it. */
export async function getHeaderPicture(userId: string, tenantId: string): Promise<(PictureBytes & { version: number }) | null> {
  const [row] = await withTenant(userId, tenantId, (tx) =>
    tx.select({ picture: printSettings.picture, contentType: printSettings.pictureContentType, updatedAt: printSettings.updatedAt }).from(printSettings).where(eq(printSettings.tenantId, tenantId)),
  );
  return row?.picture && row.contentType ? { bytes: row.picture, contentType: row.contentType, version: row.updatedAt.getTime() } : null;
}

/** Everything the top of a PDF needs. */
export async function getPdfLetterhead(session: PrintSession): Promise<{ letterhead: Letterhead; settings: PrintSettings; pictures: LetterheadPictures }> {
  const [head, logo, picture] = await Promise.all([getLetterhead(session), getLogo(session.userId, session.tenantId), getHeaderPicture(session.userId, session.tenantId)]);
  return { ...head, pictures: { logo, picture } };
}
