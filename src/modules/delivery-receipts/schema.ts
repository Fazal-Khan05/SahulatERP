import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { files } from "../files/schema";
import { salesDocuments } from "../sales/schema";
import { tenants } from "../tenant/schema";

/**
 * The photo of a delivery receipt the customer signed: which stored file (src/modules/files) shows
 * it, and for which delivery. That is the delivery note, or the invoice where the goods left on
 * the invoice itself. A delivery has one at a time; one replaced or removed keeps its row, marked
 * so. Written only by the functions of drizzle/0059_delivery_receipts.sql.
 */
export const deliveryReceipts = pgTable(
  "delivery_receipts",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    documentId: uuid("document_id").notNull(),
    fileId: uuid("file_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by"),
  },
  (t) => [
    unique("delivery_receipts_tenant_id_id_key").on(t.tenantId, t.id),
    unique("delivery_receipts_file_key").on(t.tenantId, t.fileId),
    uniqueIndex("delivery_receipts_one_each").on(t.tenantId, t.documentId).where(sql`${t.removedAt} is null`),
    foreignKey({ name: "delivery_receipts_document_fk", columns: [t.tenantId, t.documentId], foreignColumns: [salesDocuments.tenantId, salesDocuments.id] }),
    foreignKey({ name: "delivery_receipts_file_fk", columns: [t.tenantId, t.fileId], foreignColumns: [files.tenantId, files.id] }),
    check("delivery_receipts_removed_is_whole", sql`(${t.removedAt} is null) = (${t.removedBy} is null)`),
  ],
);
