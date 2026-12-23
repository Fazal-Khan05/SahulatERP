import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// The product summary on screen: an owner sells 48 pens as a bulk order (2 cartons) and 3 at the
// counter, then finds the pen from the Reports page and from the item's own page, reads how much
// was sold and to whom, switches between days, months, years and customers, downloads and prints
// it; a salesperson has no way in. What the figures add up to, returns, branches and the agreement
// with Sales by item are tested against the database in src/modules/product-summary.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let seller: TestUser;
let itemId = "";

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("product-summary-owner", { canCreateCompany: true });
  seller = await createUser("product-summary-seller", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const table = (page: Page, name: string) => shown(page.getByRole("table", { name }));
const cells = (page: Page, name: string, text: string) => table(page, name).locator("tbody tr").filter({ hasText: text }).first().locator("td");
const SOLD = "Product summary: PEN-1 Ball pen";
const BOUGHT = "Who bought PEN-1 Ball pen";

async function pickPen(page: Page) {
  const picker = page.getByRole("combobox", { name: "Item, line 1", exact: true });
  await picker.fill("PEN-1");
  await picker.press("Tab");
  await expect(picker).toHaveAttribute("data-picked", "true");
}

test("an owner sees how much of a product was sold, and who bought it", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Product Summary");
  const [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${seller.id}, ${seller.email}, 'salesperson', ${owner.id})`;
  const [piece] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [carton] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'ctn', 'Carton', ${owner.id}) returning id`;
  const [pen] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'PEN-1', 'Ball pen', ${piece.id}, 20, ${owner.id}, ${owner.id}) returning id`;
  itemId = pen.id;
  await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'INK-1', 'Ink bottle', ${piece.id}, 90, ${owner.id}, ${owner.id})`;
  await sql`insert into public.item_units (tenant_id, item_id, unit_id, factor, created_by, updated_by) values (${tenantId}, ${itemId}, ${carton.id}, 24, ${owner.id}, ${owner.id})`;
  await sql`insert into public.customers (tenant_id, name, code, credit_days, created_by, updated_by) values (${tenantId}, 'Khan Traders', 'C-001', 30, ${owner.id}, ${owner.id})`;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId, warehouseId: warehouse.id, quantity: "200", value: "600", userId: owner.id });

  // A bulk order of 2 cartons, invoiced at once.
  await page.goto("/sales/new?kind=order");
  const customer = page.getByRole("combobox", { name: "Customer", exact: true });
  await customer.fill("C-001");
  await customer.press("Tab");
  await expect(customer).toHaveAttribute("data-picked", "true");
  await pickPen(page);
  await page.getByLabel("Unit, line 1", { exact: true }).selectOption({ label: "ctn" });
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByRole("heading", { name: /^SO-2627-/ })).toBeVisible();
  await page.getByRole("button", { name: "Invoice and deliver now" }).click();
  await expect(page.getByRole("heading", { name: "Draft sales invoice" })).toBeVisible();
  await page.getByRole("button", { name: "Post invoice" }).click();
  await expect(page.getByRole("heading", { name: "SI-2627-00001" })).toBeVisible();
  // And 3 pens at the counter.
  await page.goto("/sales/counter");
  await page.getByLabel("Buyer's name").fill("Bilal Ahmed");
  await pickPen(page);
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("3");
  await expect(page.getByLabel("Cash account", { exact: true })).toHaveValue(/.+/);
  await page.getByRole("button", { name: "Record the sale and the payment" }).click();
  await expect(page.getByRole("heading", { name: "SI-2627-00002" })).toBeVisible();

  // From the Reports page: every product, the most sold first, sorted another way, then the pen.
  await page.goto("/reports");
  await page.getByRole("list", { name: "Sales analysis" }).getByRole("link", { name: "Product summary" }).click();
  await expect(cells(page, "Product summary", "PEN-1")).toHaveText(["PEN-1", "Ball pen", "pc", "51", "51", "51"]);
  await expect(table(page, "Product summary").locator("tbody tr").first()).toContainText("PEN-1");
  await page.getByRole("link", { name: "Code", exact: true }).click();
  await expect(table(page, "Product summary").locator("tbody tr").first()).toContainText("INK-1");
  // A product typed and then left is not opened by itself; one chosen from the box is.
  const box = page.getByRole("combobox", { name: "Find a product", exact: true });
  await box.fill("INK-1");
  await page.getByRole("heading", { name: "Product summary" }).click();
  await expect(page.getByRole("link", { name: "Open", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Product summary" })).toBeVisible();
  await box.fill("PEN-1");
  await page.getByRole("option", { name: /PEN-1/ }).click();

  // How much, with 2 cartons as 48 pens; and who bought it.
  await expect(page.getByRole("heading", { name: "Ball pen" })).toBeVisible();
  await expect(cells(page, SOLD, "Total")).toHaveText(["Total", "51", "3", "48", "0", "51", "1,020.00"]);
  await expect(shown(page.getByTestId("net-chart")).locator("[data-bar]")).toHaveCount(30);
  await expect(cells(page, BOUGHT, "Khan Traders").nth(3)).toHaveText("Bulk order");
  await expect(cells(page, BOUGHT, "Khan Traders").nth(4)).toHaveText("48");
  await expect(cells(page, BOUGHT, "Bilal Ahmed").nth(3)).toHaveText("Counter sale");
  await expect(table(page, BOUGHT).getByRole("link", { name: "SI-2627-00002" })).toHaveAttribute("href", /^\/sales\/[0-9a-f-]{36}$/);
  await page.getByRole("link", { name: "By customer" }).click();
  await expect(cells(page, BOUGHT, "Khan Traders (C-001)").nth(1)).toHaveText("1");
  await expect(cells(page, BOUGHT, "Bilal Ahmed (walk-in)").nth(3)).toHaveText("60.00");
  await page.getByRole("link", { name: "Yearly" }).click();
  await expect(table(page, SOLD).getByRole("columnheader", { name: "Year" })).toBeVisible();
  await expect(cells(page, SOLD, "Total")).toHaveText(["Total", "51", "3", "48", "0", "51", "1,020.00"]);
  await page.getByRole("link", { name: "Monthly" }).click();
  await expect(shown(page.getByTestId("net-chart")).locator("[data-bar]")).toHaveCount(12);

  // Files, and the letterhead with both parts on it.
  const file = await page.request.get(`/sales-reports/product-summary/export?item=${itemId}&part=buyers&format=csv`);
  expect(file.status()).toBe(200);
  const csv = await file.text();
  expect(csv).toContain("Khan Traders,Bulk order,48.00,20.00,960.00");
  expect(csv).toContain("Bilal Ahmed,Counter sale,3.00,20.00,60.00");
  for (const part of [`item=${itemId}&part=sold`, "part=products"]) {
    const sheet = await page.request.get(`/sales-reports/product-summary/export?${part}&format=xlsx`);
    expect(sheet.status()).toBe(200);
    expect(sheet.headers()["content-type"]).toContain("spreadsheetml");
  }
  await page.getByRole("link", { name: "Print" }).click();
  await expect(page.getByTestId("print-header")).toContainText("E2E Product Summary");
  await expect(cells(page, SOLD, "Total").nth(5)).toHaveText("51");
  await expect(cells(page, BOUGHT, "Total").first()).toBeVisible();

  // The item's own page leads there too.
  await page.goto(`/items/${itemId}`);
  await page.getByRole("link", { name: "Product summary" }).click();
  await expect(cells(page, SOLD, "Total").nth(5)).toHaveText("51");
});

test("a salesperson has no way in", async ({ page }) => {
  await signIn(page, seller);
  await page.goto(`/sales-reports/product-summary?item=${itemId}`);
  await expect(page.getByText("Only an owner, an accountant, an auditor or the sales manager can see the sales reports.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  expect((await page.request.get(`/sales-reports/product-summary/export?item=${itemId}&part=sold&format=csv`)).status()).toBe(404);
  expect(await (await page.request.get(`/print/sales-reports/product-summary?item=${itemId}`)).text()).not.toContain("Khan Traders");
  await page.goto(`/items/${itemId}`);
  await expect(page.getByRole("heading", { name: "Ball pen" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Product summary" })).toHaveCount(0);
});
