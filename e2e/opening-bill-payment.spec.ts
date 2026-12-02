import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch C on screen: a supplier is paid against a bill brought in with the opening balances,
// and aged payables then shows the bill paid. What it posts is tested against the database in
// src/modules/supplier-payments.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;

const day = (days: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date(Date.now() - days * 86_400_000));
const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("batchc-opening-owner", { canCreateCompany: true });
});

test.afterAll(async () => {
  await sql.end();
});

test("a payment settles an opening bill, and aged payables shows what is left of it", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Opening Pay Traders");
  const tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.suppliers (tenant_id, code, name, supplier_type, created_by, updated_by) values (${tenantId}, 'S-001', 'Sigma Imports', 'aop', ${owner.id}, ${owner.id})`;

  // The opening balances bring one unpaid bill of 12,000.
  await page.goto("/settings/opening-balances");
  await page.getByLabel("Opening date").fill(day(0));
  await page.getByRole("button", { name: "Start opening balances" }).click();
  const bill = page.locator("form").filter({ has: page.getByRole("button", { name: "Add bill" }) });
  await bill.getByLabel("Supplier").fill("Sigma Imports");
  await bill.getByLabel("Bill number").fill("B-1");
  await bill.getByLabel("Amount unpaid").fill("12000");
  await bill.getByLabel("Bill date").fill(day(20));
  await bill.getByRole("button", { name: "Add bill" }).click();
  await expect(page.getByRole("table", { name: "Unpaid bills" })).toContainText("B-1");
  await page.getByRole("button", { name: "Post opening balances" }).click();
  await expect(page.getByTestId("opening-status")).toContainText("Posted on");

  // 7,000 paid against it.
  await page.goto("/purchases/payments/new");
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: "Sigma Imports (S-001)" });
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Bills brought in with the opening balances")).toBeVisible();
  await expect(visible(page, "opening-owed-1")).toHaveText("12,000.00");
  await page.getByLabel("Amount paid (rupees)").fill("7000");
  await page.getByLabel("Paid now, opening bill 1").fill("7000");
  await expect(visible(page, "payment-settled")).toHaveText("7,000.00");
  await page.getByRole("button", { name: "Post payment" }).click();
  await expect(page.getByRole("heading", { name: "PV-2627-00001" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Bills settled" })).toContainText("Opening: B-1");
  await expect(visible(page, "payment-advance-left")).toHaveText("0.00");

  // Aged payables: 5,000 is left of it, and the report agrees with the books.
  await page.goto(`/purchase-reports/aged-payables?to=${day(0)}`);
  const report = shown(page.getByRole("table", { name: /^Aged payables/ }));
  await expect(report.getByRole("row").filter({ hasText: "Sigma Imports" })).toContainText("5,000.00");
  await expect(report.getByRole("row").filter({ hasText: "Difference" })).toContainText("0.00");
  // For the one supplier, bill by bill: the opening bill with 5,000 left.
  await page.goto(`/purchase-reports/aged-payables?to=${day(0)}&supplier=${(await sql<{ id: string }[]>`select id from public.suppliers where tenant_id = ${tenantId}`)[0].id}`);
  await expect(report.getByRole("row").filter({ hasText: "Opening: B-1" })).toContainText("5,000.00");

  // A second payment sees only what is still owed.
  await page.goto("/purchases/payments/new");
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: "Sigma Imports (S-001)" });
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(visible(page, "opening-owed-1")).toHaveText("5,000.00");
});
