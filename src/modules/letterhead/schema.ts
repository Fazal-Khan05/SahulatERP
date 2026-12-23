import { sql } from "drizzle-orm";
import { boolean, check, customType, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tenants } from "../tenant/schema";
import { PICTURE_MAX_BYTES, TEMPLATES, type SignatureLine } from "./rules";

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });

// What a company prints on its documents besides its name, logo and tax numbers: how to reach it,
// where to pay it, its terms, who signs, and how its invoices look. One row per company, made the
// first time an owner saves it; until then the defaults in rules.ts apply. Every detail is
// optional. The logo itself stays in settings, and the tax numbers in company_setup.
export const printSettings = pgTable(
  "print_settings",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    address: text(),
    phones: text(),
    email: text(),
    website: text(),
    licenceNumber: text("licence_number"),
    // Several lines each, as they are to be printed.
    bankDetails: text("bank_details"),
    terms: text(),
    // Up to three: [{ "name": "Review 01", "label": "Checked by" }].
    signatures: jsonb().$type<SignatureLine[]>().notNull().default([]),
    // The second picture of the header, such as a WhatsApp code.
    picture: bytea(),
    pictureContentType: text("picture_content_type"),
    template: text().notNull().default("modern"),
    // The colour the owner chose; null follows the logo's.
    accent: text(),
    // The colour the browser found in the logo when it was uploaded; null when it found none.
    logoAccent: text("logo_accent"),
    showPreviousBalance: boolean("show_previous_balance").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").notNull(),
  },
  (t) => [
    unique("print_settings_tenant_id_key").on(t.tenantId),
    unique("print_settings_tenant_id_id_key").on(t.tenantId, t.id),
    check("print_settings_address_length", sql`char_length(${t.address}) between 1 and 300`),
    check("print_settings_phones_length", sql`char_length(${t.phones}) between 1 and 120`),
    check("print_settings_email_length", sql`char_length(${t.email}) between 3 and 120`),
    check("print_settings_website_length", sql`char_length(${t.website}) between 1 and 120`),
    check("print_settings_licence_length", sql`char_length(${t.licenceNumber}) between 1 and 60`),
    check("print_settings_bank_length", sql`char_length(${t.bankDetails}) between 1 and 600`),
    check("print_settings_terms_length", sql`char_length(${t.terms}) between 1 and 1500`),
    check("print_settings_signatures_list", sql`case when jsonb_typeof(${t.signatures}) = 'array' then jsonb_array_length(${t.signatures}) <= 3 and octet_length(${t.signatures}::text) <= 2000 else false end`),
    check("print_settings_picture_is_whole", sql`(${t.picture} is null) = (${t.pictureContentType} is null)`),
    check("print_settings_picture_type", sql`${t.pictureContentType} in ('image/png', 'image/jpeg')`),
    check("print_settings_picture_size", sql.raw(`octet_length("picture") <= ${PICTURE_MAX_BYTES}`)),
    check("print_settings_template_known", sql.raw(`"template" in (${TEMPLATES.map((name) => `'${name}'`).join(", ")})`)),
    check("print_settings_accent_format", sql`${t.accent} ~ '^#[0-9a-f]{6}$'`),
    check("print_settings_logo_accent_format", sql`${t.logoAccent} ~ '^#[0-9a-f]{6}$'`),
  ],
);
