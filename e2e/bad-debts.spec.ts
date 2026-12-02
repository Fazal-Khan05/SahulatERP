import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch D on screen: an overdue invoice is written off from the customer's page under Collections;
// it leaves the overdue list and the aged receivables, the statement shows it, and undoing it puts
// the invoice back. What it posts, commission and what the database refuses are tested in
// src/modules/bad-debts/money-back.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let tenantId: string;
let customerId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("bad-debt-owner", { canCreateCompany: true });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const ISSUED = "2026-10-01";

test("the owner writes off an overdue invoice, and undoes it", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Bad Debt Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [item] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'HL-1', 'Helmet', ${unit.id}, 1000, ${owner.id}, ${owner.id}) returning id`;
  const [customer] = await sql`insert into public.customers (tenant_id, name, code, credit_days, created_by, updated_by) values (${tenantId}, 'Gone Traders', 'C-001', 15, ${owner.id}, ${owner.id}) returning id`;
  customerId = customer.id;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId: item.id, warehouseId: warehouse.id, quantity: "10", value: "6000", userId: owner.id });

  await page.goto("/sales/new?kind=order");
  await page.getByLabel("Date", { exact: true }).fill(ISSUED);
  const picked = page.getByRole("combobox", { name: "Customer", exact: true });
  await picked.fill("C-001");
  await picked.press("Tab");
  await expect(picked).toHaveAttribute("data-picked", "true");
  const line = page.getByRole("combobox", { name: "Item, line 1", exact: true });
  await line.fill("HL-1");
  await line.press("Tab");
  await expect(line).toHaveAttribute("data-picked", "true");
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Submit order" }).click();
  await page.getByRole("button", { name: "Invoice and deliver now" }).click();
  await shown(page.getByLabel("Date of invoice")).fill(ISSUED);
  await page.getByRole("button", { name: "Post invoice" }).click();
  await page.getByRole("button", { name: "Post invoice" }).click();
  await expect(page.getByRole("heading", { name: "SI-2627-00001" })).toBeVisible();

  await page.goto("/recovery/overdue");
  await expect(shown(page.getByRole("table", { name: "Overdue customers" }))).toContainText("Gone Traders");

  // From the customer's page: more than is owed is refused as typed; the whole of it is written off.
  await page.goto(`/recovery/customers/${customerId}`);
  await page.getByRole("link", { name: "Write off a bad debt" }).click();
  await expect(page.getByRole("heading", { name: "Write off a bad debt" })).toBeVisible();
  await page.getByLabel("Write off of SI-2627-00001").fill("3000.01");
  await shown(page.getByLabel("Why")).fill("Shop closed, owner cannot be traced");
  await page.getByRole("button", { name: "Write off" }).click();
  await expect(visible(page, "form-error")).toContainText("at most 3000.00");
  await page.getByLabel("Write off of SI-2627-00001").fill("3000");
  await page.getByRole("button", { name: "Write off" }).click();
  await expect(page.getByRole("heading", { name: "BD-2627-00001" })).toBeVisible();
  await expect(visible(page, "document-status")).toContainText("SI-2627-00001 (3,000.00)");
  const lines = await sql<{ line: string }[]>`
    select a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line from public.journals j
    join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
    where j.tenant_id = ${tenantId} and j.document_number = 'BD-2627-00001' order by l.line_no`;
  expect(lines.map((r) => r.line)).toEqual(["5340 3000 0", "1200 0 3000"]);

  // Off the overdue list and the aged receivables; on the statement.
  await page.goto("/recovery/overdue");
  await expect(shown(page.getByRole("table", { name: "Overdue customers" }))).toHaveCount(0);
  await page.goto("/recovery/ageing");
  await expect(page.getByText("Gone Traders")).toHaveCount(0);
  await page.goto(`/recovery/statements?customer=${customerId}&from=2026-10-01`);
  await expect(shown(page.getByRole("table", { name: "Statement" })).locator("tr").filter({ hasText: "Written off as bad debt" })).toContainText("3,000.00");
  await expect(visible(page, "statement-closing")).toHaveText("0.00");

  // Undone: the invoice is owed again.
  await shown(page.getByRole("navigation", { name: "Collections" })).getByRole("link", { name: "Bad debts" }).click();
  await shown(page.getByRole("table", { name: "Write-offs" })).getByRole("link", { name: "BD-2627-00001" }).click();
  await expect(shown(page.getByRole("table", { name: "In the books" }))).toContainText("5340 Bad debts");
  await shown(page.getByLabel("Why")).fill("Owner found, will pay");
  await page.getByRole("button", { name: "Undo write-off" }).click();
  await expect(visible(page, "document-status")).toContainText("Owner found, will pay");
  await page.goto("/recovery/overdue");
  await expect(shown(page.getByRole("table", { name: "Overdue customers" }))).toContainText("Gone Traders");
});
