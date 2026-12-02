import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { journals } from "../ledger/schema";
import { openingBalances } from "../opening/schema";
import { customers } from "../parties/schema";
import { salesDocuments } from "../sales/schema";
import { tenants } from "../tenant/schema";

// Writing off a bad debt (batch D, 2026-12-02): the owner or an accountant writes off all or part
// of what a customer owes on one or more invoices, with a reason. Its own number (BD-2627-00001),
// and one journal, written only by the database's own function in one act
// (drizzle/0050_customer_refunds_write_offs.sql); the app's role reads.
//
//   debit   Bad debts (expense)                      what is written off of the invoice
//   credit  Trade receivables (the customer)         the same, a line for each invoice
//
// What a write-off that stands takes off an invoice counts as settled (app.receivable_items), so
// the invoice leaves the overdue list and the ageing. It releases no commission: commission is
// released only by money that came in. Undone by a reversal with a reason; money that comes in
// afterwards is a normal receipt. The sales tax on the invoice stays as declared.

export const badDebtWriteOffs = pgTable(
  "bad_debt_write_offs",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    number: text().notNull(),
    writeOffDate: date("write_off_date", { mode: "string" }).notNull(),
    customerId: uuid("customer_id").notNull(),
    // The sum of its lines.
    amount: numeric({ precision: 20, scale: 4 }).notNull(),
    reason: text().notNull(),
    // posted or cancelled (undone).
    status: text().notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by"),
    cancelReason: text("cancel_reason"),
    cancelDate: date("cancel_date", { mode: "string" }),
    journalId: uuid("journal_id").notNull(),
    reversalJournalId: uuid("reversal_journal_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("bad_debt_write_offs_tenant_id_id_key").on(t.tenantId, t.id),
    unique("bad_debt_write_offs_number_key").on(t.tenantId, t.number),
    foreignKey({ name: "bad_debt_write_offs_customer_fk", columns: [t.tenantId, t.customerId], foreignColumns: [customers.tenantId, customers.id] }),
    foreignKey({ name: "bad_debt_write_offs_journal_fk", columns: [t.tenantId, t.journalId], foreignColumns: [journals.tenantId, journals.id] }),
    foreignKey({ name: "bad_debt_write_offs_reversal_fk", columns: [t.tenantId, t.reversalJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    index("bad_debt_write_offs_tenant_date_idx").on(t.tenantId, t.writeOffDate),
    index("bad_debt_write_offs_tenant_customer_idx").on(t.tenantId, t.customerId),
    check("bad_debt_write_offs_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e14`),
    check("bad_debt_write_offs_status_known", sql`${t.status} in ('posted', 'cancelled')`),
    check("bad_debt_write_offs_number_format", sql`${t.number} ~ '^BD-[0-9]{4}-[0-9]{5,}$'`),
    check("bad_debt_write_offs_reason_length", sql`char_length(btrim(${t.reason})) between 3 and 300`),
    check(
      "bad_debt_write_offs_cancelled_is_whole",
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.status} = 'cancelled') = (${t.cancelledBy} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelReason} is not null) and (${t.status} = 'cancelled') = (${t.cancelDate} is not null)
        and (${t.status} = 'cancelled') = (${t.reversalJournalId} is not null)`,
    ),
    check("bad_debt_write_offs_cancel_reason_length", sql`char_length(btrim(${t.cancelReason})) between 3 and 300`),
  ],
);

/** One invoice (or opening balance) of a write-off: how much of it, and the sales tax inside that. */
export const badDebtWriteOffLines = pgTable(
  "bad_debt_write_off_lines",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    writeOffId: uuid("write_off_id").notNull(),
    lineNo: integer("line_no").notNull(),
    invoiceId: uuid("invoice_id"),
    openingBalanceId: uuid("opening_balance_id"),
    amount: numeric({ precision: 20, scale: 4 }).notNull(),
    // The share of the amount that was sales tax (and further and extra tax) on the invoice: it
    // stays declared, and is shown for the tax adviser.
    taxPart: numeric("tax_part", { precision: 20, scale: 4 }).notNull().default("0"),
  },
  (t) => [
    unique("bad_debt_write_off_lines_tenant_id_id_key").on(t.tenantId, t.id),
    unique("bad_debt_write_off_lines_line_key").on(t.tenantId, t.writeOffId, t.lineNo),
    foreignKey({ name: "bad_debt_write_off_lines_write_off_fk", columns: [t.tenantId, t.writeOffId], foreignColumns: [badDebtWriteOffs.tenantId, badDebtWriteOffs.id] }),
    foreignKey({ name: "bad_debt_write_off_lines_invoice_fk", columns: [t.tenantId, t.invoiceId], foreignColumns: [salesDocuments.tenantId, salesDocuments.id] }),
    foreignKey({ name: "bad_debt_write_off_lines_opening_fk", columns: [t.tenantId, t.openingBalanceId], foreignColumns: [openingBalances.tenantId, openingBalances.id] }),
    index("bad_debt_write_off_lines_write_off_idx").on(t.tenantId, t.writeOffId),
    index("bad_debt_write_off_lines_invoice_idx").on(t.tenantId, t.invoiceId).where(sql`${t.invoiceId} is not null`),
    index("bad_debt_write_off_lines_opening_idx").on(t.tenantId, t.openingBalanceId).where(sql`${t.openingBalanceId} is not null`),
    check("bad_debt_write_off_lines_one_target", sql`(${t.invoiceId} is null) <> (${t.openingBalanceId} is null)`),
    check("bad_debt_write_off_lines_amount_sane", sql`${t.amount} > 0 and ${t.amount} < 1e14 and ${t.taxPart} >= 0 and ${t.taxPart} <= ${t.amount}`),
    check("bad_debt_write_off_lines_line_no_positive", sql`${t.lineNo} >= 1`),
  ],
);
