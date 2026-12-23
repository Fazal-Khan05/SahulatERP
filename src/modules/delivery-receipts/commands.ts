import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import type { ObjectStore } from "@/lib/storage";
import { fileNameSchema, storageKey } from "@/modules/files/rules";
import { files } from "@/modules/files/schema";
import { can, firstIssue, type TenantContext } from "@/modules/tenant/rules";
import { checkPhoto } from "./rules";

// The commands behind the signed receipt of a delivery. A photo is a stored file
// (src/modules/files) tied to its delivery by app.attach_delivery_receipt, which also writes the
// audit row (drizzle/0059_delivery_receipts.sql).

const NOT_YOURS = "Your role does not manage deliveries.";
const NOT_FOUND = "That delivery is not in this company.";
const AGAIN = "The photo could not be kept. Try again.";

function refusal(error: unknown): UserError | null {
  if (error instanceof UserError) return error;
  switch (pgCode(error)) {
    case "42501":
      return new UserError(NOT_YOURS);
    case "SE495":
      return new UserError(NOT_FOUND);
    case "SE496":
      return new UserError("Only a posted delivery has a signed receipt.");
    case "SE497":
      return new UserError("The receipt is kept with this invoice's delivery note. Reload the page and try again.");
    case "SE498":
      return new UserError(AGAIN);
    case "SE499":
      return new UserError("This photo has been replaced or removed since. Reload the page.");
    default:
      return null;
  }
}

/**
 * Keeps a photo as the signed receipt of a delivery, in place of the one there was. The object
 * store is an outside system, so the intent is recorded first (a "pending" file row), the bytes
 * are sent, and the outcome is recorded after: the row becomes "stored" and is tied to the
 * delivery in one transaction. If the send fails nothing claims a receipt exists, and the photo
 * there was is still the delivery's.
 */
export async function keepDeliveryReceipt(ctx: TenantContext, store: Pick<ObjectStore, "put">, documentId: unknown, input: { name: unknown; bytes: Uint8Array }): Promise<{ id: string }> {
  if (!can(ctx.role, "delivery.manage")) throw new UserError(NOT_YOURS);
  if (!isUuid(documentId)) throw new UserError(NOT_FOUND);
  const name = fileNameSchema.safeParse(input.name);
  if (!name.success) throw new UserError(firstIssue(name.error));
  const checked = checkPhoto(input.bytes);
  if (!checked.ok) throw new UserError(checked.reason);
  const fileId = randomUUID();
  const key = storageKey(ctx.tenantId, fileId);
  try {
    await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      // Under row-level security: a delivery of another company, or one this member may not see, is not found.
      const [document] = await tx.execute<{ status: string }>(sql`select status from public.sales_documents where tenant_id = ${ctx.tenantId} and id = ${documentId} and kind in ('delivery', 'invoice')`);
      if (!document) throw new UserError(NOT_FOUND);
      if (document.status !== "submitted") throw new UserError("Only a posted delivery has a signed receipt.");
      await tx.insert(files).values({ id: fileId, tenantId: ctx.tenantId, storageKey: key, name: name.data, contentType: checked.contentType, sizeBytes: input.bytes.length, createdBy: ctx.userId });
    });
    await store.put(key, input.bytes, checked.contentType);
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const marked = await tx
        .update(files)
        .set({ status: "stored", storedAt: sql`now()` })
        .where(and(eq(files.tenantId, ctx.tenantId), eq(files.id, fileId)))
        .returning({ id: files.id });
      // Nothing marked means this person's role changed between the two steps.
      if (marked.length === 0) throw new UserError(AGAIN);
      const [row] = await tx.execute<{ id: string }>(sql`select app.attach_delivery_receipt(${documentId}::uuid, ${fileId}::uuid) as id`);
      return { id: row.id };
    });
  } catch (error) {
    throw refusal(error) ?? error;
  }
}

/** Takes the photo off a delivery. It is kept, with its file, out of everyone's sight but the owner's and the auditor's. */
export async function removeDeliveryReceipt(ctx: TenantContext, documentId: unknown, receiptId: unknown): Promise<void> {
  if (!can(ctx.role, "delivery.manage")) throw new UserError(NOT_YOURS);
  if (!isUuid(documentId) || !isUuid(receiptId)) throw new UserError(NOT_FOUND);
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.remove_delivery_receipt(${documentId}::uuid, ${receiptId}::uuid)`));
  } catch (error) {
    throw refusal(error) ?? error;
  }
}
