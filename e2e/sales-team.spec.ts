import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, salespersonLabel, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Salespeople by code and name, on screen, in a company with Payroll off: the owner adds someone
// with no login, finds them by part of their name on a sale, and stops offering them; an old
// shared draft stays shared until one person is chosen; and a signed-in salesperson sees their own
// sales only. What each earns, and is paid, is tested in src/modules/sales-team/sales-team.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let seller: TestUser;
let tenantId: string;
let sellerLabel: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("sales-team-owner", { canCreateCompany: true });
  seller = await createUser("sales-team-seller", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const box = (page: Page, name: string) => shown(page.getByRole("combobox", { name, exact: true }));
const people = (page: Page) => shown(page.getByRole("table", { name: "Sales team" })).locator("tbody tr");

async function pick(page: Page, name: string, typed: string) {
  await box(page, name).fill(typed);
  await box(page, name).press("Tab");
  await expect(box(page, name)).toHaveAttribute("data-picked", "true");
}

test("the owner adds a salesperson with no login and credits a sale to them", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Sales Team Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${seller.id}, ${seller.email}, 'salesperson', ${owner.id})`;
  sellerLabel = await salespersonLabel(sql, tenantId, seller.id);
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'BP-100', 'Brake pad', ${unit.id}, 110, ${owner.id}, ${owner.id})`;
  await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', ${owner.id}, ${owner.id})`;

  await page.goto("/settings/branches");
  await shown(page.getByRole("link", { name: "Sales team" })).click();
  await expect(page).toHaveURL(/\/settings\/sales-team$/);
  await expect(people(page)).toHaveCount(2);
  await page.getByLabel("Name", { exact: true }).fill("Nadeem Akhtar");
  await page.getByRole("button", { name: "Add salesperson" }).click();
  await expect(page.getByText("Added as S-003. They can be chosen on a sale now.")).toBeVisible();
  await expect(visible(page, "salesperson-S-003")).toContainText("Nadeem Akhtar");
  await expect(visible(page, "salesperson-S-003").getByTestId("salesperson-status")).toHaveText("Offered");

  // One box, found by part of the name; no percentage and no second person.
  await page.goto("/sales/new?kind=order");
  await pick(page, "Customer", "khan");
  await pick(page, "Item, line 1", "BP-100");
  await shown(page.getByLabel("Quantity, line 1", { exact: true })).fill("10");
  await expect(shown(page.getByLabel(/share|salesperson 2/i))).toHaveCount(0);
  await box(page, "Salesperson").fill("Nobody Here");
  await box(page, "Salesperson").press("Tab");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(visible(page, "form-error")).toContainText("Salesperson");
  await pick(page, "Salesperson", "nadeem");
  await expect(box(page, "Salesperson")).toHaveValue("S-003 Nadeem Akhtar");
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByRole("heading", { name: "SO-2627-00001" })).toBeVisible();
  await expect(shown(page.getByText("S-003 Nadeem Akhtar")).first()).toBeVisible();
  const stored = await sql`select p.name, s.share_percent::text as share from public.sales_line_salespeople s join public.sales_people p on p.id = s.user_id where s.tenant_id = ${tenantId}`;
  expect([...stored]).toEqual([{ name: "Nadeem Akhtar", share: "100.0000" }]);
});

test("someone no longer offered is not found on a new sale", async ({ page }) => {
  await signIn(page, owner);
  await page.goto("/settings/sales-team");
  await visible(page, "salesperson-S-003").getByRole("button", { name: "Stop offering" }).click();
  await expect(visible(page, "salesperson-S-003").getByTestId("salesperson-status")).toHaveText("Not offered");
  await page.goto("/sales/new?kind=order");
  await box(page, "Salesperson").click();
  await expect(page.getByRole("option", { name: sellerLabel })).toBeVisible();
  await expect(page.getByRole("option", { name: /Nadeem/ })).toHaveCount(0);
  // The old order still says who sold it.
  await page.goto("/sales");
  await shown(page.getByRole("link", { name: "SO-2627-00001" })).first().click();
  await expect(shown(page.getByText("S-003 Nadeem Akhtar")).first()).toBeVisible();
});

test("a draft shared before stays shared until one person is chosen", async ({ page }) => {
  await signIn(page, owner);
  await page.goto("/sales/new?kind=order");
  await pick(page, "Customer", "khan");
  await pick(page, "Item, line 1", "BP-100");
  await shown(page.getByLabel("Quantity, line 1", { exact: true })).fill("4");
  await pick(page, "Salesperson", sellerLabel);
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(page).toHaveURL(/\/sales\/[0-9a-f-]{36}$/);
  const draft = page.url().split("/").pop()!;
  // As a draft written before this change was: 70 and 30.
  await sql`update public.sales_line_salespeople set share_percent = 70 where document_id = ${draft}`;
  await sql`insert into public.sales_line_salespeople (tenant_id, document_id, line_id, user_id, share_percent, created_by) select tenant_id, document_id, line_id, ${owner.id}, 30, created_by from public.sales_line_salespeople where document_id = ${draft}`;
  const shares = async () => (await sql<{ share: string }[]>`select round(share_percent)::text as share from public.sales_line_salespeople where document_id = ${draft} order by 1 desc`).map((row) => row.share);
  await page.reload();
  await expect(visible(page, "shared-sale")).toContainText("70%");
  await shown(page.getByLabel("Quantity, line 1", { exact: true })).fill("5");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect.poll(async () => (await sql`select round(quantity)::text as q from public.sales_lines where document_id = ${draft}`)[0].q).toBe("5");
  expect(await shares()).toEqual(["70", "30"]);
  await page.reload();
  await page.getByRole("button", { name: "Choose one salesperson" }).click();
  await pick(page, "Salesperson", sellerLabel);
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect.poll(shares).toEqual(["100"]);
});

test("a salesperson sees their own sales, and cannot change the team", async ({ page }) => {
  await signIn(page, seller);
  await page.goto("/sales?kind=order");
  await expect(shown(page.getByRole("link", { name: "SO-2627-00001" }))).toHaveCount(0);
  await page.goto("/settings/sales-team");
  await expect(shown(page.getByText("Your role does not include the sales team."))).toBeVisible();
});

test("the sales team and the sale fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, owner);
  for (const path of ["/settings/sales-team", "/sales/new?kind=order"]) {
    await page.goto(path);
    await expect(shown(page.getByRole("heading")).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(375);
  }
});
