import "server-only";
import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { contacts } from "@/modules/parties/schema";
import { selectBaseCurrency } from "@/modules/sales/queries";
import { can, type TenantContext } from "@/modules/tenant/rules";

/**
 * The phone to open WhatsApp to: a customer's primary contact's, or any contact's that has one.
 * Null when there is none, or when this member may not read contacts. As written in the record;
 * normalizePhone makes it international.
 */
export async function getCustomerPhone(ctx: TenantContext, customerId: string): Promise<string | null> {
  if (!can(ctx.role, "customer.read") || !isUuid(customerId)) return null;
  const [row] = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx
      .select({ phone: contacts.phone })
      .from(contacts)
      .where(and(eq(contacts.tenantId, ctx.tenantId), eq(contacts.customerId, customerId), isNotNull(contacts.phone)))
      .orderBy(desc(contacts.isPrimary), asc(contacts.createdAt))
      .limit(1),
  );
  return row?.phone ?? null;
}

/** A customer's phone and the company's base currency (what statements and reminders are written in), in one trip. */
export async function getShareFacts(ctx: TenantContext, customerId: string): Promise<{ phone: string | null; baseCurrency: string }> {
  const phone = getCustomerPhone(ctx, customerId);
  const base = withTenant(ctx.userId, ctx.tenantId, (tx) => selectBaseCurrency(tx, ctx.tenantId));
  return { phone: await phone, baseCurrency: (await base) ?? "PKR" };
}
