import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { employees } from "../payroll/schema";
import { tenants } from "../tenant/schema";

/**
 * A person a sale can be credited to: known by a code and a name, with or without a login, on the
 * payroll or not. Sales, commission plans, the sales hierarchy, commission and its payments all
 * point here (drizzle/0058_sales_people.sql says why, and what keeps the rows in step).
 *
 * Someone who signs in has the id of their login, so everything written before this table existed
 * still names them. Everyone else has an id of their own.
 */
export const salesPeople = pgTable(
  "sales_people",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    // The login's id for someone who signs in.
    id: uuid().notNull().defaultRandom(),
    // For someone on the employee list, the employee's own code and name, kept in step by the
    // database: the sales team reads them here, never the employee record with its CNIC and pay.
    code: text().notNull(),
    name: text().notNull(),
    employeeId: uuid("employee_id"),
    // A login given to someone who was already selling without one: this row is the login's, and
    // the sales, plan and commission stand under the person named here.
    sameAs: uuid("same_as"),
    // Offered for new sales. The owner turns it off for someone who should not be picked any more.
    active: boolean().notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").notNull(),
  },
  (t) => [
    primaryKey({ name: "sales_people_pkey", columns: [t.tenantId, t.id] }),
    unique("sales_people_employee_key").on(t.tenantId, t.employeeId),
    uniqueIndex("sales_people_code_key").on(t.tenantId, sql`lower(${t.code})`),
    foreignKey({ name: "sales_people_employee_fk", columns: [t.tenantId, t.employeeId], foreignColumns: [employees.tenantId, employees.id] }),
    foreignKey({ name: "sales_people_same_as_fk", columns: [t.tenantId, t.sameAs], foreignColumns: [t.tenantId, t.id] }),
    check("sales_people_code_format", sql`${t.code} ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$'`),
    check("sales_people_name_length", sql`char_length(btrim(${t.name})) between 2 and 120 and ${t.name} = btrim(${t.name})`),
    check("sales_people_same_as_sane", sql`${t.sameAs} is null or (${t.sameAs} <> ${t.id} and ${t.employeeId} is null)`),
  ],
);
