import { expect } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Sharing by WhatsApp on screen: a posted invoice, a customer statement and a reminder for an
// overdue customer each have a button that opens a wa.me link with a short message typed in; a
// customer with no phone gets a button that says so. The number and message rules are tested in
// src/modules/whatsapp-share. Nothing is sent: the link only opens WhatsApp.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let salesperson: TestUser;
const ids: Record<string, string> = {};

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("share-owner", { canCreateCompany: true });
  salesperson = await createUser("share-seller", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const inDays = (days: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10) + days)).toISOString().slice(0, 10);
};
const message = (href: string | null) => decodeURIComponent((href ?? "").split("?text=")[1] ?? "");

test("a posted invoice, a statement and a reminder open WhatsApp with the customer's number and a short message", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Share Traders");
  const [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${salesperson.id}, ${salesperson.email}, 'salesperson', ${owner.id})`;
  const [branch] = await sql`select id from public.branches where tenant_id = ${tenantId}`;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  const customers: Record<string, string> = {};
  for (const [key, name, code] of [["khan", "Khan Autos", "C-001"], ["nophone", "Walk-in Rider", "C-002"]]) {
    const [row] = await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, ${name}, ${code}, ${owner.id}, ${owner.id}) returning id`;
    customers[key] = row.id;
  }
  await sql`insert into public.contacts (tenant_id, customer_id, name, phone, created_by, updated_by) values (${tenantId}, ${customers.khan}, 'Mr Khan', '0300-1234567', ${owner.id}, ${owner.id})`;
  const invoice = async (key: string, customerId: string, number: string, due: string) => {
    const [row] = await sql`
      insert into public.sales_documents (tenant_id, kind, status, number, document_date, due_date, customer_id, warehouse_id, branch_id, currency, taxed, prices_include_tax, total, gross_total, value_total, submitted_at, submitted_by, buyer_name, created_by, updated_by)
      values (${tenantId}, 'invoice', 'submitted', ${number}, ${inDays(-30)}, ${due}, ${customerId}, ${warehouse.id}, ${branch.id}, 'PKR', false, false, 12500, 12500, 12500, now(), ${owner.id}, 'Buyer', ${owner.id}, ${owner.id}) returning id`;
    ids[key] = row.id;
  };
  await invoice("khan", customers.khan, "SI-2627-00001", inDays(-10));
  await invoice("nophone", customers.nophone, "SI-2627-00002", inDays(-5));
  ids.khanCustomer = customers.khan;
  ids.noPhoneCustomer = customers.nophone;

  // The invoice: whoever can read it, here the owner.
  await page.goto(`/sales/${ids.khan}`);
  const share = page.getByTestId("whatsapp-share");
  await expect(share).toHaveAttribute("data-has-number", "yes");
  const href = await share.getAttribute("href");
  expect(href).toMatch(/^https:\/\/wa\.me\/923001234567\?text=/);
  const invoiceText = message(href);
  expect(invoiceText).toContain("E2E Share Traders");
  expect(invoiceText).toContain("SI-2627-00001");
  expect(invoiceText).toContain("PKR 12,500.00");
  expect(invoiceText).toContain(`due ${Number(inDays(-10).slice(8))} `);
  expect(invoiceText).toContain("The PDF follows.");
  await expect(share).toHaveAttribute("target", "_blank");

  // The statement.
  await page.goto(`/recovery/statements?customer=${ids.khanCustomer}`);
  const statement = page.getByTestId("statement-whatsapp");
  await expect(statement).toHaveAttribute("href", /^https:\/\/wa\.me\/923001234567\?text=/);
  expect(message(await statement.getAttribute("href"))).toContain("Your statement of account");

  // The reminder, on the overdue customer's page.
  await page.goto(`/recovery/customers/${ids.khanCustomer}`);
  const reminder = page.getByTestId("reminder-whatsapp");
  await expect(reminder).toHaveAttribute("href", /^https:\/\/wa\.me\/923001234567\?text=/);
  const reminderText = message(await reminder.getAttribute("href"));
  expect(reminderText).toContain("PKR 12,500.00 is past its due date");
  expect(reminderText).toContain("SI-2627-00001");
});

test("a customer with no phone gets a button that says so, and WhatsApp opens without a number", async ({ page }) => {
  await signIn(page, owner);
  await page.goto(`/sales/${ids.nophone}`);
  const share = page.getByTestId("whatsapp-share");
  await expect(share).toContainText("no phone saved");
  await expect(share).toHaveAttribute("data-has-number", "no");
  await expect(share).toHaveAttribute("href", /^https:\/\/wa\.me\/\?text=/);
  await expect(page.getByTestId("whatsapp-share-no-phone")).toBeVisible();
  await page.goto(`/recovery/customers/${ids.noPhoneCustomer}`);
  await expect(page.getByTestId("reminder-whatsapp")).toHaveAttribute("href", /^https:\/\/wa\.me\/\?text=/);
});

test("a member who cannot read the invoice is shown no button", async ({ page }) => {
  // The invoice is the owner's, which a salesperson cannot open: the button is for whoever can read the document.
  await signIn(page, salesperson);
  await page.goto(`/sales/${ids.khan}`);
  await expect(page.getByTestId("whatsapp-share")).toHaveCount(0);
});
