import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, numeric, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { accounts, journals } from "../ledger/schema";
import { customers } from "../parties/schema";
import { receipts } from "../receipts/schema";
import { salesDocuments } from "../sales/schema";
import { tenants } from "../tenant/schema";

// Money paid back to a customer (batch D, 2026-12-02): out of a cash or bank account, against the
// customer's credit (an advance not yet used, an overpayment, or a credit note's credit after the
// invoice was paid). Its own number (CR-2627-00001), one journal, written only by the database's
// own function in one act (drizzle/0050_customer_refunds_write_offs.sql); the app's role reads.
//
//   debit   Advances from customers (the customer)   the amount
//   credit  the cash or bank account                 the amount
//
// Each refund says which receipts' advances and which credit notes' credit it used up
// (customer_refund_sources), so that credit is never also set against an invoice. Cancelled by a
// reversal with a reason, never changed.

export const customerRefunds = pgTable(
  "customer_refunds",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    number: text().notNull(),
    refundDate: date("refund_date", { mode: "string" }).notNull(),
    customerId: uuid("customer_id").notNull(),
    // The cash or bank account the money went out of.
    accountId: uuid("account_id").notNull(),
    amount: numeric({ precision: 20, scale: 4 }).notNull(),
    reference: text(),
    memo: text(),
    // posted or cancelled.
    status: text().notNull(),
    journalId: uuid("journal_id").notNull(),
    reversalJournalId: uuid("reversal_journal_id"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by"),
    cancelReason: text("cancel_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("customer_refunds_tenant_id_id_key").on(t.tenantId, t.id),
    unique("customer_refunds_number_key").on(t.tenantId, t.number),
    foreignKey({ name: "customer_refunds_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    foreignKey({ name: "customer_refunds_account_fk", columns: [t.tenantId, t.accountId], foreignColumns: [accounts.tenantId, accounts.id] }),
    foreignKey({ name: "customer_refunds_journal_fk", columns: [t.tenantId, t.journalId], foreignColumns: [journals.tenantId, journals.id] }),
    foreignKey({ name: "customer_refunds_reversal_fk", columns: [t.tenantId, t.reversalJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    index("customer_refunds_tenant_date_idx").on(t.tenantId, t.refundDate),
    index("customer_refunds_tenant_customer_idx").on(t.tenantId, t.customerId),
    check("customer_refunds_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e14`),
    check("customer_refunds_status_known", sql`${t.status} in ('posted', 'cancelled')`),
    check("customer_refunds_number_format", sql`${t.number} ~ '^CR-[0-9]{4}-[0-9]{5,}$'`),
    check(
      "customer_refunds_cancelled_is_whole",
      sql`(${t.status} = 'cancelled') = (${t.reversalJournalId} is not null) and (${t.status} = 'cancelled') = (${t.cancelledAt} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelledBy} is not null) and (${t.status} = 'cancelled') = (${t.cancelReason} is not null)`,
    ),
    check("customer_refunds_text_length", sql`char_length(btrim(${t.reference})) between 1 and 60 and char_length(btrim(${t.memo})) between 1 and 300`),
  ],
);

/** Whose credit a refund used up: a receipt's advance or a credit note's credit, and how much of it. */
export const customerRefundSources = pgTable(
  "customer_refund_sources",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    refundId: uuid("refund_id").notNull(),
    receiptId: uuid("receipt_id"),
    creditNoteId: uuid("credit_note_id"),
    amount: numeric({ precision: 20, scale: 4 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("customer_refund_sources_tenant_id_id_key").on(t.tenantId, t.id),
    foreignKey({ name: "customer_refund_sources_refund_fk", columns: [t.tenantId, t.refundId], foreignColumns: [customerRefunds.tenantId, customerRefunds.id] }),
    foreignKey({ name: "customer_refund_sources_receipt_fk", columns: [t.tenantId, t.receiptId], foreignColumns: [receipts.tenantId, receipts.id] }),
    foreignKey({ name: "customer_refund_sources_credit_note_fk", columns: [t.tenantId, t.creditNoteId], foreignColumns: [salesDocuments.tenantId, salesDocuments.id] }),
    index("customer_refund_sources_refund_idx").on(t.tenantId, t.refundId),
    index("customer_refund_sources_receipt_idx").on(t.tenantId, t.receiptId).where(sql`${t.receiptId} is not null`),
    index("customer_refund_sources_credit_note_idx").on(t.tenantId, t.creditNoteId).where(sql`${t.creditNoteId} is not null`),
    check("customer_refund_sources_one_source", sql`(${t.receiptId} is null) <> (${t.creditNoteId} is null)`),
    check("customer_refund_sources_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e14`),
  ],
);
