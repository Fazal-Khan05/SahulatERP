import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch D on screen: a customer pays more than they owe; the owner pays the advance back out of
// cash from the customer's page under Collections, is refused more than the credit, cancels the
// refund, and finds both on the customer statement. A recovery officer has no way in. What each
// posts and what the database refuses are tested in src/modules/bad-debts/money-back.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let collector: TestUser;
let tenantId: string;
let customerId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("refund-owner", { canCreateCompany: true });
  collector = await createUser("refund-collector", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const journal = async (number: string) =>
  (
    await sql<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id = ${tenantId} and j.document_number = ${number} order by l.line_no`
  ).map((row) => row.line);

test("the owner pays a customer's advance back, and cancels it", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Refund Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${collector.id}, ${collector.email}, 'recovery_officer', ${owner.id})`;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [item] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'HL-1', 'Helmet', ${unit.id}, 1000, ${owner.id}, ${owner.id}) returning id`;
  const [customer] = await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', ${owner.id}, ${owner.id}) returning id`;
  customerId = customer.id;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId: item.id, warehouseId: warehouse.id, quantity: "10", value: "6000", userId: owner.id });

  // An invoice for 5,000, then 8,000 received in cash: 3,000 is the customer's advance.
  await page.goto("/sales/new?kind=order");
  const picked = page.getByRole("combobox", { name: "Customer", exact: true });
  await picked.fill("C-001");
  await picked.press("Tab");
  await expect(picked).toHaveAttribute("data-picked", "true");
  const line = page.getByRole("combobox", { name: "Item, line 1", exact: true });
  await line.fill("HL-1");
  await line.press("Tab");
  await expect(line).toHaveAttribute("data-picked", "true");
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Submit order" }).click();
  await page.getByRole("button", { name: "Invoice and deliver now" }).click();
  await page.getByRole("button", { name: "Post invoice" }).click();
  await expect(page.getByRole("heading", { name: "SI-2627-00001" })).toBeVisible();
  await page.goto("/receipts/new");
  await shown(page.getByLabel("Customer name or code")).fill("C-001");
  await page.getByRole("button", { name: "Find" }).click();
  await page.getByRole("list", { name: "Customers found" }).getByRole("link", { name: "Khan Autos" }).click();
  await page.getByLabel("Amount received").fill("8000");
  await page.getByRole("button", { name: "Oldest invoices first" }).click();
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(page.getByRole("heading", { name: "RC-2627-00001" })).toBeVisible();

  // From the customer's page under Collections.
  await page.goto(`/recovery/customers/${customerId}`);
  await page.getByRole("link", { name: "Pay money back" }).click();
  await expect(page.getByRole("heading", { name: "Pay money back" })).toBeVisible();
  await expect(visible(page, "refund-credit")).toHaveText("In all: 3,000.00");
  await page.getByLabel("Paid out of").selectOption({ label: "1111 Cash in hand" });
  await page.getByLabel("Amount", { exact: true }).fill("4000");
  await page.getByRole("button", { name: "Pay money back" }).click();
  await expect(visible(page, "form-error")).toContainText("more than the customer's credit");
  await page.getByLabel("Amount", { exact: true }).fill("2500");
  await page.getByLabel("Reference (cheque or slip no.)").fill("Voucher 12");
  await page.getByRole("button", { name: "Pay money back" }).click();
  await expect(page.getByText("Paid back as CR-2627-00001.")).toBeVisible();
  expect(await journal("CR-2627-00001")).toEqual(["2130 2500 0", "1111 0 2500"]);
  await page.reload();
  await expect(visible(page, "refund-credit")).toHaveText("In all: 500.00");

  // Listed under Collections, Refunds; cancelled with a reason.
  await shown(page.getByRole("navigation", { name: "Collections" })).getByRole("link", { name: "Refunds" }).click();
  await shown(page.getByRole("table", { name: "Refunds" })).getByRole("link", { name: "CR-2627-00001" }).click();
  await expect(page.getByRole("heading", { name: "CR-2627-00001" })).toBeVisible();
  await expect(shown(page.getByRole("table", { name: "In the books" }))).toContainText("2130 Advances from customers");
  await shown(page.getByLabel("Why")).fill("Customer kept it for the next order");
  await page.getByRole("button", { name: "Cancel refund" }).click();
  await expect(visible(page, "document-status")).toContainText("Cancelled: Customer kept it for the next order.");
  await expect(shown(page.getByRole("table", { name: "Taken back" }))).toBeVisible();

  // The statement shows both.
  await page.goto(`/recovery/statements?customer=${customerId}`);
  const statement = shown(page.getByRole("table", { name: "Statement" }));
  await expect(statement.locator("tr").filter({ hasText: "Money paid back" })).toContainText("2,500.00");
  await expect(statement.locator("tr").filter({ hasText: "Refund cancelled" })).toContainText("CR-2627-00001 cancelled");
});

test("a recovery officer has no way in", async ({ page }) => {
  await signIn(page, collector);
  await page.goto(`/recovery/customers/${customerId}`);
  await expect(page.getByRole("heading", { name: "Khan Autos" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Pay money back" })).toHaveCount(0);
  await page.goto(`/recovery/refunds/new?customer=${customerId}`);
  await expect(page.getByText("Your role does not include refunds to customers.")).toBeVisible();
});
