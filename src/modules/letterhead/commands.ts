import "server-only";
import { eq, sql } from "drizzle-orm";
import { audit, withTenant } from "@/db";
import { UserError } from "@/lib/errors";
import { can, checkLogo, firstIssue, type TenantContext } from "@/modules/tenant/rules";
import { PICTURE_MAX_BYTES, printSettingsSchema } from "./rules";
import { printSettings } from "./schema";

/**
 * Saves what the company prints on its documents and how its invoices look.
 * `picture`: bytes to set a new one, null to remove it, undefined to leave it alone.
 */
export async function updatePrintSettings(ctx: TenantContext, input: { [key: string]: unknown; picture?: Uint8Array | null }): Promise<void> {
  if (!can(ctx.role, "branding.update")) throw new UserError("Only an owner can change these settings.");
  const { picture: newPicture, ...rest } = input;
  const parsed = printSettingsSchema.safeParse(rest);
  if (!parsed.success) throw new UserError(firstIssue(parsed.error));
  const values = parsed.data;

  let picture: { picture: Uint8Array | null; pictureContentType: string | null } | undefined;
  if (newPicture === null) picture = { picture: null, pictureContentType: null };
  if (newPicture instanceof Uint8Array) {
    if (newPicture.length > PICTURE_MAX_BYTES) throw new UserError("The second picture must be 256 KB or smaller.");
    const checked = checkLogo(newPicture);
    // A PDF draws no other kind, and this picture is there to be scanned from paper.
    if (!checked.ok || checked.contentType === "image/webp") throw new UserError("Use a PNG or JPEG for the second picture.");
    picture = { picture: newPicture, pictureContentType: checked.contentType };
  }

  await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const said = {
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
      picture: sql<boolean>`${printSettings.picture} is not null`,
    };
    // The logo's colour is written when the logo is (updateBranding). This form, which may have been open
    // since before that, only fills it in for a logo from before colours were read.
    const logoAccent = sql`coalesce(print_settings.logo_accent, ${values.logoAccent}::text)`;
    const [before] = await tx.select(said).from(printSettings).where(eq(printSettings.tenantId, ctx.tenantId));
    const [{ id, ...after }] = await tx
      .insert(printSettings)
      .values({ tenantId: ctx.tenantId, ...values, ...picture, createdBy: ctx.userId, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: printSettings.tenantId, set: { ...values, ...picture, logoAccent, updatedAt: sql`now()`, updatedBy: ctx.userId } })
      .returning({ id: printSettings.id, ...said });
    // The audit row says whether there is a second picture, never the image itself.
    await audit(tx, ctx, { action: "print_settings.update", entity: "print_settings", entityId: id, before: before ?? null, after });
  });
}
