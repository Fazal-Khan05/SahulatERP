import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, numeric, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { accounts, journals } from "../ledger/schema";
import { suppliers } from "../parties/schema";
import { supplierPayments } from "../supplier-payments/schema";
import { supplierReturns } from "../supplier-returns/schema";
import { branches, tenants } from "../tenant/schema";

// Money back from a supplier (Batch C): the supplier pays back, into a cash or bank account,
// some of what it holds of the company's: what is left of a payment made ahead (an advance), or
// of what it owes back for goods sent back (a return's credit). Recorded in one act of the
// database, with its own number (RS-2627-00001), and cancelled only by reversing its journal.
// The app's role reads these tables and never writes them.
export const supplierRefunds = pgTable(
  "supplier_refunds",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    // posted or cancelled.
    status: text().notNull().default("posted"),
    number: text().notNull(),
    refundDate: date("refund_date", { mode: "string" }).notNull(),
    supplierId: uuid("supplier_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    // The cash or bank account the money came into.
    accountId: uuid("account_id").notNull(),
    amount: numeric({ precision: 20, scale: 2 }).notNull(),
    reference: text(),
    note: text(),
    journalId: uuid("journal_id").notNull(),
    reversalJournalId: uuid("reversal_journal_id"),
    cancelledOn: date("cancelled_on", { mode: "string" }),
    cancelReason: text("cancel_reason"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("supplier_refunds_tenant_id_id_key").on(t.tenantId, t.id),
    unique("supplier_refunds_number_key").on(t.tenantId, t.number),
    foreignKey({ name: "supplier_refunds_supplier_fk", columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
    foreignKey({ name: "supplier_refunds_branch_fk", columns: [t.tenantId, t.branchId], foreignColumns: [branches.tenantId, branches.id] }),
    foreignKey({ name: "supplier_refunds_account_fk", columns: [t.tenantId, t.accountId], foreignColumns: [accounts.tenantId, accounts.id] }),
    foreignKey({ name: "supplier_refunds_journal_fk", columns: [t.tenantId, t.journalId], foreignColumns: [journals.tenantId, journals.id] }),
    foreignKey({ name: "supplier_refunds_reversal_fk", columns: [t.tenantId, t.reversalJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    index("supplier_refunds_tenant_date_idx").on(t.tenantId, t.refundDate),
    index("supplier_refunds_tenant_supplier_idx").on(t.tenantId, t.supplierId),
    check("supplier_refunds_status_known", sql`${t.status} in ('posted', 'cancelled')`),
    check("supplier_refunds_number_format", sql`${t.number} ~ '^RS-[0-9]{4}-[0-9]{5,}$'`),
    check("supplier_refunds_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e16`),
    check("supplier_refunds_reference_length", sql`char_length(btrim(${t.reference})) between 1 and 60`),
    check("supplier_refunds_note_length", sql`char_length(btrim(${t.note})) between 1 and 500`),
    check(
      "supplier_refunds_cancelled_is_whole",
      sql`(${t.status} = 'cancelled') = (${t.reversalJournalId} is not null) and (${t.status} = 'cancelled') = (${t.cancelledOn} is not null) and (${t.status} = 'cancelled') = (${t.cancelReason} is not null) and (${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.status} = 'cancelled') = (${t.cancelledBy} is not null)`,
    ),
    check("supplier_refunds_cancel_reason_length", sql`char_length(btrim(${t.cancelReason})) between 3 and 300`),
  ],
);

// What a refund takes back, and from where: what is left of one posted payment (an advance) or
// of one posted return's credit.
export const supplierRefundSources = pgTable(
  "supplier_refund_sources",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    refundId: uuid("refund_id").notNull(),
    paymentId: uuid("payment_id"),
    returnId: uuid("return_id"),
    amount: numeric({ precision: 20, scale: 2 }).notNull(),
  },
  (t) => [
    unique("supplier_refund_sources_tenant_id_id_key").on(t.tenantId, t.id),
    foreignKey({ name: "supplier_refund_sources_refund_fk", columns: [t.tenantId, t.refundId], foreignColumns: [supplierRefunds.tenantId, supplierRefunds.id] }),
    foreignKey({ name: "supplier_refund_sources_payment_fk", columns: [t.tenantId, t.paymentId], foreignColumns: [supplierPayments.tenantId, supplierPayments.id] }),
    foreignKey({ name: "supplier_refund_sources_return_fk", columns: [t.tenantId, t.returnId], foreignColumns: [supplierReturns.tenantId, supplierReturns.id] }),
    index("supplier_refund_sources_tenant_refund_idx").on(t.tenantId, t.refundId),
    index("supplier_refund_sources_payment_idx")
      .on(t.tenantId, t.paymentId)
      .where(sql`${t.paymentId} is not null`),
    index("supplier_refund_sources_return_idx")
      .on(t.tenantId, t.returnId)
      .where(sql`${t.returnId} is not null`),
    check("supplier_refund_sources_one_source", sql`(${t.paymentId} is null) <> (${t.returnId} is null)`),
    check("supplier_refund_sources_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e16`),
  ],
);
