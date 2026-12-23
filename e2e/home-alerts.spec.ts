import { expect } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Home's "Approvals and alerts" on screen: each line has a count and a link, and shows only to a role
// that can read the thing. The counts behind every line, and what a member limited to a branch is
// shown, are tested against the database in src/modules/alerts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let collector: TestUser;
let payroll: TestUser;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("alerts-owner", { canCreateCompany: true });
  collector = await createUser("alerts-collector", { canCreateCompany: false });
  payroll = await createUser("alerts-payroll", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

/** A day from today in Pakistan, the app's own date, as YYYY-MM-DD. */
const inDays = (days: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10) + days)).toISOString().slice(0, 10);
};

test("the owner's Home lists what needs them, each line with a count and a link", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Alerts Traders");
  const [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${collector.id}, ${collector.email}, 'recovery_officer', ${owner.id}), (${tenantId}, ${payroll.id}, ${payroll.email}, 'payroll_administrator', ${owner.id})`;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  await sql`insert into public.items (tenant_id, code, name, base_unit_id, reorder_level, created_by, updated_by) values (${tenantId}, 'HL-1', 'Helmet', ${unit.id}, 10, ${owner.id}, ${owner.id}), (${tenantId}, 'GL-1', 'Gloves', ${unit.id}, 5, ${owner.id}, ${owner.id})`;
  const [customer] = await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', ${owner.id}, ${owner.id}) returning id`;
  const [branch] = await sql`select id from public.branches where tenant_id = ${tenantId}`;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  // An invoice 12 days past due, and a draft invoice made 9 days ago.
  await sql`
    insert into public.sales_documents (tenant_id, kind, status, number, document_date, due_date, customer_id, warehouse_id, branch_id, currency, taxed, prices_include_tax, total, gross_total, value_total, submitted_at, submitted_by, buyer_name, created_by, updated_by)
    values (${tenantId}, 'invoice', 'submitted', 'SI-2627-00001', ${inDays(-40)}, ${inDays(-12)}, ${customer.id}, ${warehouse.id}, ${branch.id}, 'PKR', false, false, 25000, 25000, 25000, now(), ${owner.id}, 'Khan Autos', ${owner.id}, ${owner.id})`;
  await sql`
    insert into public.sales_documents (tenant_id, kind, status, document_date, customer_id, warehouse_id, branch_id, currency, taxed, prices_include_tax, total, gross_total, value_total, created_by, updated_by, created_at)
    values (${tenantId}, 'invoice', 'draft', ${inDays(-9)}, ${customer.id}, ${warehouse.id}, ${branch.id}, 'PKR', false, false, 100, 100, 100, ${owner.id}, ${owner.id}, now() - interval '9 days')`;
  // A promise to pay that falls today.
  await sql`insert into public.payment_promises (tenant_id, customer_id, amount, made_on, promised_on, created_by) values (${tenantId}, ${customer.id}, 5000, ${inDays(-3)}, ${inDays(0)}, ${owner.id})`;

  await page.goto("/");
  const card = page.getByRole("list", { name: "Approvals and alerts" });
  await expect(card).toBeVisible();
  await expect(page.getByTestId("alert-reorder").getByTestId("alert-count")).toHaveText("2");
  await expect(page.getByTestId("alert-reorder")).toContainText("2 items are at or below their reorder level");
  await expect(page.getByTestId("alert-overdue")).toContainText("1 customer is past due");
  await expect(page.getByTestId("alert-overdue")).toContainText("25,000.00 overdue");
  await expect(page.getByTestId("alert-promises")).toContainText("1 due today");
  await expect(page.getByTestId("alert-draft-invoices")).toContainText("1 draft invoice is over 7 days old");
  // Nothing for what is not there: no bills, orders, cheques or counts.
  for (const none of ["bills", "orders", "cheques", "draft-bills", "draft-counts"]) await expect(page.getByTestId(`alert-${none}`)).toHaveCount(0);

  await page.getByTestId("alert-overdue").getByRole("link").click();
  await expect(page).toHaveURL(/\/recovery\/overdue$/);
  await expect(page.getByTestId("overdue-total")).toHaveText("25,000.00");
});

test("each role sees only the lines it can read", async ({ page }) => {
  // The recovery officer reads what customers owe, not stock or drafts.
  await signIn(page, collector);
  await page.goto("/");
  await expect(page.getByTestId("alert-overdue")).toBeVisible();
  await expect(page.getByTestId("alert-promises")).toBeVisible();
  for (const hidden of ["reorder", "draft-invoices", "bills", "orders"]) await expect(page.getByTestId(`alert-${hidden}`)).toHaveCount(0);
});

test("a role that reads none of it is told nothing needs attention", async ({ page }) => {
  await signIn(page, payroll);
  await page.goto("/");
  await expect(page.getByText("Nothing needs your attention.").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Approvals and alerts" })).toHaveCount(0);
});
