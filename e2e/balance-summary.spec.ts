import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// The balance summary on screen: one customer who still owes on an invoice, one who paid ahead.
// The three parts, the way from a due date to its invoices and from a customer to their
// statement, the filter, the file, the printed page and a phone. The figures over a full month,
// and what each role may see, are tested in src/modules/recovery/balance.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let collector: TestUser;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("balance-owner", { canCreateCompany: true });
  collector = await createUser("balance-collector", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const rail = (page: Page) => page.getByRole("navigation", { name: "Main" });
const parts = (page: Page) => page.getByRole("navigation", { name: "Balance summary" });
const row = (page: Page, table: string, text: string) => shown(page.getByRole("table", { name: table })).locator("tr").filter({ hasText: text });
const ISSUED = "2026-10-01";

/** Cash from a customer, set against their oldest invoices as far as it goes. */
async function receive(page: Page, code: string, name: string, amount: string) {
  await page.goto("/receipts/new");
  await shown(page.getByLabel("Customer name or code")).fill(code);
  await page.getByRole("button", { name: "Find" }).click();
  await page.getByRole("list", { name: "Customers found" }).getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name: `Receipt from ${name}` })).toBeVisible();
  await page.getByLabel("Amount received").fill(amount);
  const oldest = page.getByRole("button", { name: "Oldest invoices first" });
  if (await oldest.isVisible()) await oldest.click();
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(page.getByRole("heading", { name: /^RC-2627-/ })).toBeVisible();
}

test("the owner sees who owes, how it changed and what is due, and each part agrees with the books", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Balance Traders");
  const [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${collector.id}, ${collector.email}, 'recovery_officer', ${owner.id})`;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [item] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'HL-1', 'Helmet', ${unit.id}, 1000, ${owner.id}, ${owner.id}) returning id`;
  const [khan] = await sql`insert into public.customers (tenant_id, name, code, credit_days, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', 15, ${owner.id}, ${owner.id}) returning id`;
  await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Early Payer Stores', 'C-002', ${owner.id}, ${owner.id})`;
  await sql`insert into public.party_addresses (tenant_id, customer_id, line, city, created_by, updated_by) values (${tenantId}, ${khan.id}, 'Shop 7', 'Lahore', ${owner.id}, ${owner.id})`;
  await sql`insert into public.contacts (tenant_id, customer_id, name, phone, created_by, updated_by) values (${tenantId}, ${khan.id}, 'Khan', '0300-0000007', ${owner.id}, ${owner.id})`;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId: item.id, warehouseId: warehouse.id, quantity: "10", value: "6000", userId: owner.id });

  // An invoice of 3,000 dated 1 October, with 15 days' credit: late since the 16th.
  await page.goto("/sales/new?kind=order");
  const picked = page.getByRole("combobox", { name: "Customer", exact: true });
  await picked.fill("C-001");
  await picked.press("Tab");
  await expect(picked).toHaveAttribute("data-picked", "true");
  const line = page.getByRole("combobox", { name: "Item, line 1", exact: true });
  await line.fill("HL-1");
  await line.press("Tab");
  await expect(line).toHaveAttribute("data-picked", "true");
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("3");
  // Last, once the pickers have answered: a date typed before the page is ready goes back to today.
  await page.getByLabel("Date", { exact: true }).fill(ISSUED);
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue(ISSUED);
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByRole("heading", { name: "SO-2627-00001" })).toBeVisible();
  await page.getByRole("button", { name: "Invoice and deliver now" }).click();
  await expect(page.getByRole("heading", { name: "Draft sales invoice" })).toBeVisible();
  await shown(page.getByLabel("Date of invoice")).fill(ISSUED);
  await page.getByRole("button", { name: "Post invoice" }).click();
  // A changed draft is saved and shown first; the second press posts it.
  await expect(shown(page.getByRole("status"))).toContainText("Saved, not posted yet");
  await page.getByRole("button", { name: "Post invoice" }).click();
  await expect(page.getByRole("heading", { name: "SI-2627-00001" })).toBeVisible();
  // Today Khan Autos pays 1,000 of it, and another customer pays 500 ahead.
  await receive(page, "C-001", "Khan Autos", "1000");
  await receive(page, "C-002", "Early Payer Stores", "500");

  // From Collections: 2,000 owed, all late; the 500 paid ahead is beside it, not inside it.
  await rail(page).getByRole("link", { name: "Collections", exact: true }).click();
  await page.getByRole("navigation", { name: "Collections" }).getByRole("link", { name: "Balance summary" }).click();
  await expect(page).toHaveURL(/\/recovery\/balance$/);
  await expect(visible(page, "total-owed")).toContainText("2,000.00");
  await expect(visible(page, "total-overdue")).toContainText("2,000.00");
  await expect(visible(page, "total-credit")).toContainText("500.00");
  const owes = "Balance summary: who owes you";
  await expect(row(page, owes, "Khan Autos")).toContainText("0300-0000007");
  await expect(row(page, owes, "Khan Autos")).toContainText("Lahore");
  await expect(row(page, owes, "Khan Autos")).toContainText("1,000.00");
  await expect(row(page, owes, "Difference").locator("td").nth(5)).toHaveText("0.00");

  // With a filter on, it says what the totals are for.
  await page.getByLabel("City").selectOption("Lahore");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(visible(page, "report-period")).toContainText("Totals are only for customers in Lahore");
  await expect(row(page, owes, "Early Payer Stores")).toHaveCount(0);
  await page.getByLabel("City").selectOption("");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(row(page, owes, "Early Payer Stores")).toHaveCount(1);

  // How it changed, month by month over the last year: 3,000 sold in October, 1,500 received today.
  await parts(page).getByRole("link", { name: "How it changed" }).click();
  await page.getByLabel("Show", { exact: true }).selectOption("month");
  await page.getByLabel("From").fill("2026-09-01");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  const changed = "Balance summary: how it changed";
  await expect(row(page, changed, "October 2026").locator("td")).toHaveText(["October 2026", "0.00", "3,000.00", "", "", "3,000.00"], { useInnerText: true });
  await expect(row(page, changed, "The whole period").locator("td")).toHaveText(["The whole period", "0.00", "3,000.00", "-1,500.00", "0.00", "1,500.00"], { useInnerText: true });
  await expect(row(page, changed, "Difference").locator("td").last()).toHaveText("0.00");

  // What is due: the late invoice first, and opened from there.
  await parts(page).getByRole("link", { name: "What is due" }).click();
  await page.getByRole("link", { name: "Overdue", exact: true }).click();
  await expect(row(page, "Overdue invoices", "SI-2627-00001")).toContainText("2,000.00");
  await expect(row(page, "Overdue invoices", "SI-2627-00001").getByRole("link")).toHaveAttribute("href", /^\/sales\//);
  await row(page, "Overdue invoices", "Khan Autos").getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Customer statements" })).toBeVisible();
  await expect(visible(page, "statement-closing")).toHaveText("2,000.00");

  // The files and the printed page carry the same rows.
  const csv = await page.request.get("/recovery/balance/export?format=csv&view=due&open=overdue");
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain("SI-2627-00001");
  const xlsx = await page.request.get("/recovery/balance/export?format=xlsx");
  expect(xlsx.status()).toBe(200);
  expect(xlsx.headers()["content-type"]).toContain("spreadsheetml");
  await page.goto("/print/balance-summary");
  await expect(page.getByTestId("print-header")).toContainText("E2E Balance Traders");
  await expect(row(page, owes, "Khan Autos")).toContainText("2,000.00");

  // It is on the Reports page too.
  await page.goto("/reports");
  await page.getByRole("link", { name: "Balance summary" }).click();
  await expect(visible(page, "total-owed")).toContainText("2,000.00");
});

test("the recovery officer reads it on a phone, without the sales team or the books", async ({ page }) => {
  await signIn(page, collector);
  await page.setViewportSize({ width: 375, height: 812 });
  for (const view of ["owing", "change", "due&open=overdue"]) {
    await page.goto(`/recovery/balance?view=${view}`);
    await expect(shown(page.getByRole("table")).first()).toBeVisible();
    await expect(page.getByLabel("Salesperson")).toHaveCount(0);
    await expect(page.getByText("In the books")).toHaveCount(0);
    // Nothing pushes the page wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth), view).toBeLessThanOrEqual(375);
  }
  await expect(row(page, "Overdue invoices", "SI-2627-00001")).toContainText("Due 16-10-2026, ");
  await expect(shown(page.getByRole("table", { name: "Overdue invoices" }).getByRole("columnheader"))).toHaveText(["Customer and invoice", "Still to pay"]);
  await page.goto("/recovery/balance");
  await expect(row(page, "Balance summary: who owes you", "Khan Autos")).toContainText("0300-0000007 · Lahore");
});
