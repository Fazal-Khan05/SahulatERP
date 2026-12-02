import { sql } from "drizzle-orm";
import { check, date, foreignKey, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { journals } from "../ledger/schema";
import { tenants } from "../tenant/schema";

// Year-end close (batch G, 2026-12-03). Once all twelve months of a fiscal year are locked, one
// journal dated the year's last day moves every income and expense account's balance to
// Retained earnings (YC-2627-00001). Written only by the database's own function, in one act with
// its audit rows (drizzle/0053_period_close_fixed_assets.sql); undone only by an owner, with a
// reason, by a reversal on the same day, after which the year can be closed again.

export const yearCloses = pgTable(
  "year_closes",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    // The fiscal year: its first and last day.
    yearStart: date("year_start", { mode: "string" }).notNull(),
    yearEnd: date("year_end", { mode: "string" }).notNull(),
    number: text().notNull(),
    // The year's profit moved to retained earnings; negative for a loss.
    profit: numeric({ precision: 20, scale: 4 }).notNull(),
    // posted, or reversed (undone).
    status: text().notNull(),
    journalId: uuid("journal_id").notNull(),
    reversalJournalId: uuid("reversal_journal_id"),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedBy: uuid("reversed_by"),
    reverseReason: text("reverse_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("year_closes_tenant_id_id_key").on(t.tenantId, t.id),
    unique("year_closes_number_key").on(t.tenantId, t.number),
    // A year is closed once at a time: an undone close stays, and the year can be closed again.
    uniqueIndex("year_closes_one_posted_key").on(t.tenantId, t.yearStart).where(sql`${t.status} = 'posted'`),
    foreignKey({ name: "year_closes_journal_fk", columns: [t.tenantId, t.journalId], foreignColumns: [journals.tenantId, journals.id] }),
    foreignKey({ name: "year_closes_reversal_fk", columns: [t.tenantId, t.reversalJournalId], foreignColumns: [journals.tenantId, journals.id] }),
    check("year_closes_status_known", sql`${t.status} in ('posted', 'reversed')`),
    check("year_closes_year_sane", sql`extract(day from ${t.yearStart}) = 1 and ${t.yearEnd} = (${t.yearStart} + interval '1 year' - interval '1 day')::date`),
    check("year_closes_number_format", sql`${t.number} ~ '^YC-[0-9]{4}-[0-9]{5,}$'`),
    check(
      "year_closes_reversed_is_whole",
      sql`(${t.status} = 'reversed') = (${t.reversalJournalId} is not null) and (${t.status} = 'reversed') = (${t.reversedAt} is not null)
        and (${t.status} = 'reversed') = (${t.reversedBy} is not null) and (${t.status} = 'reversed') = (${t.reverseReason} is not null)`,
    ),
    check("year_closes_reason_length", sql`char_length(btrim(${t.reverseReason})) between 3 and 300`),
  ],
);
