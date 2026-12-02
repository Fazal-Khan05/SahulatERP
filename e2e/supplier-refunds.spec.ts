import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch C on screen: money back from a supplier. An owner pays a supplier ahead, the supplier
// pays part of it back in cash, and the money back, entered by mistake a second time, is
// cancelled. What each posts is tested against the database in src/modules/supplier-payments.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let tenantId: string;

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const journal = async (number: string) =>
  (
    await sql<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id = ${tenantId} and j.document_number = ${number} order by l.line_no`
  ).map((row) => row.line);

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("batchc-refund-owner", { canCreateCompany: true });
});

test.afterAll(async () => {
  await sql.end();
});

test("a supplier pays back part of an advance; recorded, then cancelled by reversal", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Refund Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.suppliers (tenant_id, code, name, supplier_type, created_by, updated_by) values (${tenantId}, 'S-001', 'Sialkot Gear', 'aop', ${owner.id}, ${owner.id})`;

  // 10,000 paid ahead in cash.
  await page.goto("/purchases/payments/new");
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: "Sialkot Gear (S-001)" });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Amount paid (rupees)").fill("10000");
  await page.getByRole("button", { name: "Post payment" }).click();
  await expect(page.getByRole("heading", { name: "PV-2627-00001" })).toBeVisible();

  // Money back: nothing yet, then 4,000 of the advance.
  await page.goto("/purchases/refunds");
  await expect(page.getByText("No money back from a supplier yet.")).toBeVisible();
  await page.getByRole("link", { name: "New money back" }).click();
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: "Sialkot Gear (S-001)" });
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(visible(page, "left-1")).toHaveText("10,000.00");
  await page.getByLabel("Came back, line 1").fill("10000.01");
  await page.getByRole("button", { name: "Record the money back" }).click();
  await expect(visible(page, "form-error")).toContainText("10000.00 is left of it");
  await page.getByLabel("Came back, line 1").fill("4000");
  await expect(visible(page, "refund-total")).toHaveText("4,000.00");
  await page.getByLabel("Cheque number or bank reference").fill("Cash slip 9");
  await page.getByRole("button", { name: "Record the money back" }).click();
  await expect(page.getByRole("heading", { name: "RS-2627-00001" })).toBeVisible();
  await expect(visible(page, "refund-amount")).toHaveText("4,000.00");
  await expect(visible(page, "document-status")).toHaveText("Recorded");
  expect(await journal("RS-2627-00001")).toEqual(["1111 4000 0", "1210 0 4000"]);
  // The payment shows what is left of it.
  await page.getByRole("link", { name: "PV-2627-00001" }).click();
  await expect(visible(page, "payment-advance-left")).toHaveText("6,000.00");

  // Cancelled: its journal is reversed, and the whole advance is left again.
  await page.goto("/purchases/refunds");
  await page.getByRole("link", { name: "RS-2627-00001" }).click();
  await page.getByLabel("Reason").fill("Entered by mistake");
  await page.getByRole("button", { name: "Cancel money back" }).click();
  await expect(visible(page, "document-status")).toHaveText("Cancelled");
  const [{ held }] = await sql<{ held: string }[]>`
    select coalesce(sum(l.debit - l.credit), 0)::numeric(20,2)::text as held from public.journal_lines l join public.accounts a on a.id = l.account_id
    where l.tenant_id = ${tenantId} and a.control_type = 'supplier_advances'`;
  expect(held).toBe("10000.00");
});
