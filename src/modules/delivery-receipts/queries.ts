import "server-only";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { can, type TenantContext } from "@/modules/tenant/rules";
import type { SalesDocument } from "@/modules/sales/queries";
import { PHOTO_TYPES, receiptKeeper, type PhotoType } from "./rules";

export type DeliveryReceipt = { id: string; keptAt: Date; sizeBytes: number };

/** Where a document's photo is kept, the photo if there is one, and whether this member may change it. */
export type ReceiptOfDocument = { keeper: { id: string; kind: "delivery" | "invoice"; number: string | null }; receipt: DeliveryReceipt | null; manages: boolean };

/**
 * The signed receipt of a delivery note or an invoice. Null when the document has none to keep,
 * or its delivery note is not one this member may see (row-level security decides).
 */
export async function getDeliveryReceipt(ctx: TenantContext, document: Parameters<typeof receiptKeeper>[0]): Promise<ReceiptOfDocument | null> {
  const keeper = receiptKeeper(document);
  if (keeper === null) return null;
  const [row] = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ kind: "delivery" | "invoice"; number: string | null; status: SalesDocument["status"]; id: string | null; created_at: Date | null; size_bytes: number | null }>(sql`
      select d.kind, d.number, d.status, r.id, r.created_at, f.size_bytes
      from public.sales_documents d
      left join public.delivery_receipts r on r.tenant_id = d.tenant_id and r.document_id = d.id and r.removed_at is null
      left join public.files f on f.tenant_id = r.tenant_id and f.id = r.file_id
      where d.tenant_id = ${ctx.tenantId} and d.id = ${keeper}`),
  );
  if (!row) return null;
  return {
    keeper: { id: keeper, kind: row.kind, number: row.number },
    receipt: row.id && row.created_at && row.size_bytes !== null ? { id: row.id, keptAt: new Date(row.created_at), sizeBytes: row.size_bytes } : null,
    manages: row.status === "submitted" && can(ctx.role, "delivery.manage"),
  };
}

/** Where a photo's bytes are, for whoever may see its delivery and while it is still in use; null otherwise. */
export async function getReceiptPhoto(ctx: TenantContext, receiptId: string): Promise<{ storageKey: string; contentType: PhotoType } | null> {
  if (!isUuid(receiptId)) return null;
  const [row] = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<{ storage_key: string; content_type: string }>(sql`
      select f.storage_key, f.content_type
      from public.delivery_receipts r
      join public.files f on f.tenant_id = r.tenant_id and f.id = r.file_id and f.status = 'stored'
      where r.tenant_id = ${ctx.tenantId} and r.id = ${receiptId} and r.removed_at is null`),
  );
  const contentType = PHOTO_TYPES.find((type) => type === row?.content_type);
  return row && contentType ? { storageKey: row.storage_key, contentType } : null;
}
