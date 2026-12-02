import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { items } from "../items/schema";
import { journals } from "../ledger/schema";
import { branches, tenants } from "../tenant/schema";
import { warehouses } from "../warehouses/schema";

// Stock sent from a warehouse of one branch to a warehouse of another (batch E, 2026-12-02). Two
// steps, as a lorry from Karachi to Lahore takes days: sent, the goods leave the first warehouse
// at their weighted-average cost and are on the road; received, they arrive in the second worth
// exactly that. Each step is one act of the database's own function (drizzle/0052), which moves
// the stock, posts the step's journal in that step's branch and writes the audit row; the app's
// role only reads these tables.

/** One transfer between branches (BT-2627-00001): in transit, then received. */
export const stockBranchTransfers = pgTable(
  "stock_branch_transfers",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    number: text().notNull(),
    // in_transit or received.
    status: text().notNull(),
    sentDate: date("sent_date", { mode: "string" }).notNull(),
    fromWarehouseId: uuid("from_warehouse_id").notNull(),
    toWarehouseId: uuid("to_warehouse_id").notNull(),
    // The two warehouses' branches, kept with the transfer so who may see it is asked in one place.
    fromBranchId: uuid("from_branch_id").notNull(),
    toBranchId: uuid("to_branch_id").notNull(),
    note: text(),
    // What the goods left at, in all: the sum of the lines.
    value: numeric({ precision: 20, scale: 4 }).notNull(),
    // None when the goods were worth nothing.
    sentJournalId: uuid("sent_journal_id"),
    receivedDate: date("received_date", { mode: "string" }),
    receivedJournalId: uuid("received_journal_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    receivedBy: uuid("received_by"),
    // Sent at and by.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("stock_branch_transfers_tenant_id_id_key").on(t.tenantId, t.id),
    unique("stock_branch_transfers_number_key").on(t.tenantId, t.number),
    foreignKey({ name: "stock_branch_transfers_from_fk", columns: [t.tenantId, t.fromWarehouseId], foreignColumns: [warehouses.tenantId, warehouses.id] }),
    foreignKey({ name: "stock_branch_transfers_to_fk", columns: [t.tenantId, t.toWarehouseId], foreignColumns: [warehouses.tenantId, warehouses.id] }),
    foreignKey({ name: "stock_branch_transfers_from_branch_fk", columns: [t.tenantId, t.fromBranchId], foreignColumns: [branches.tenantId, branches.id] }),
    foreignKey({ name: "stock_branch_transfers_to_branch_fk", columns: [t.tenantId, t.toBranchId], foreignColumns: [branches.tenantId, branches.id] }),
    foreignKey({ name: "stock_branch_transfers_sent_journal_fk", columns: [t.tenantId, t.sentJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    foreignKey({ name: "stock_branch_transfers_received_journal_fk", columns: [t.tenantId, t.receivedJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    index("stock_branch_transfers_tenant_date_idx").on(t.tenantId, t.sentDate),
    check("stock_branch_transfers_status_known", sql`${t.status} in ('in_transit', 'received')`),
    check("stock_branch_transfers_two_branches", sql`${t.fromBranchId} <> ${t.toBranchId} and ${t.fromWarehouseId} <> ${t.toWarehouseId}`),
    check("stock_branch_transfers_number_format", sql`${t.number} ~ '^BT-[0-9]{4}-[0-9]{5,}$'`),
    check("stock_branch_transfers_note_length", sql`char_length(btrim(${t.note})) between 1 and 500`),
    check("stock_branch_transfers_value_sane", sql`${t.value} >= 0 and ${t.value} < 1e16`),
    check("stock_branch_transfers_journal_when_worth", sql`(${t.value} > 0) = (${t.sentJournalId} is not null) and (${t.status} = 'received' and ${t.value} > 0) = (${t.receivedJournalId} is not null)`),
    check(
      "stock_branch_transfers_received_is_whole",
      sql`(${t.status} = 'received') = (${t.receivedDate} is not null) and (${t.status} = 'received') = (${t.receivedAt} is not null) and (${t.status} = 'received') = (${t.receivedBy} is not null) and (${t.receivedDate} is null or ${t.receivedDate} >= ${t.sentDate})`,
    ),
  ],
);

/** An item and how much of it was sent, with what it left at. */
export const stockBranchTransferLines = pgTable(
  "stock_branch_transfer_lines",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    transferId: uuid("transfer_id").notNull(),
    lineNo: integer("line_no").notNull(),
    itemId: uuid("item_id").notNull(),
    quantity: numeric({ precision: 20, scale: 4 }).notNull(),
    // What it left the first warehouse at, and arrives in the second at.
    value: numeric({ precision: 20, scale: 4 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("stock_branch_transfer_lines_tenant_id_id_key").on(t.tenantId, t.id),
    unique("stock_branch_transfer_lines_line_key").on(t.tenantId, t.transferId, t.lineNo),
    unique("stock_branch_transfer_lines_item_key").on(t.tenantId, t.transferId, t.itemId),
    foreignKey({ name: "stock_branch_transfer_lines_transfer_fk", columns: [t.tenantId, t.transferId], foreignColumns: [stockBranchTransfers.tenantId, stockBranchTransfers.id] }),
    foreignKey({ name: "stock_branch_transfer_lines_item_fk", columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
    check("stock_branch_transfer_lines_line_no_positive", sql`${t.lineNo} >= 1`),
    check("stock_branch_transfer_lines_quantity_sane", sql`${t.quantity} > 0 and ${t.quantity} < 1e12`),
    check("stock_branch_transfer_lines_value_sane", sql`${t.value} >= 0 and ${t.value} < 1e16`),
  ],
);
