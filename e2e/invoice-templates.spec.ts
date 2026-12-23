import { expect, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// The company's printed page on screen: an owner uploads a logo and its colour is picked up,
// fills in the letterhead and chooses a template with the preview following, and an invoice then
// prints that way, with what the customer owed before it for those who may see that.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let seller: TestUser;
let tenantId: string;
let orderId: string;
let invoiceId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("templates-owner", { canCreateCompany: true });
  seller = await createUser("templates-seller", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

/** A red logo on white, drawn by the browser so the test needs no file. */
async function redLogo(page: Page): Promise<Buffer> {
  const address = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 60;
    const pen = canvas.getContext("2d")!;
    pen.fillStyle = "#ffffff";
    pen.fillRect(0, 0, 120, 60);
    pen.fillStyle = "#c81e1e";
    pen.fillRect(10, 10, 60, 40);
    return canvas.toDataURL("image/png");
  });
  return Buffer.from(address.split(",")[1], "base64");
}

/** An order for so many brake pads, submitted. Gives its id. */
async function takeOrder(page: Page, quantity: string, number: string): Promise<string> {
  await page.goto("/sales/new?kind=order");
  for (const [box, code] of [["Customer", "C-001"], ["Item, line 1", "BP-100"]]) {
    const picked = page.getByRole("combobox", { name: box, exact: true });
    await picked.fill(code);
    await picked.press("Tab");
    await expect(picked).toHaveAttribute("data-picked", "true");
  }
  await page.getByLabel("Quantity, line 1", { exact: true }).fill(quantity);
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByRole("heading", { name: number })).toBeVisible();
  return page.url().split("/").pop()!;
}

/** The order's invoice, posted. Gives its id. */
async function invoice(page: Page, order: string, number: string): Promise<string> {
  await page.goto(`/sales/${order}`);
  await page.getByRole("button", { name: "Invoice and deliver now" }).click();
  await expect(page.getByRole("heading", { name: "Draft sales invoice" })).toBeVisible();
  const id = page.url().split("/").pop()!;
  await page.getByRole("button", { name: "Post invoice" }).click();
  await expect(page.getByRole("heading", { name: number })).toBeVisible();
  return id;
}

const save = async (page: Page) => {
  await page.getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "Saved" })).toBeVisible();
};

test("an owner uploads a logo, and the invoice template takes its colour from it", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Template Traders");
  [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${seller.id}, ${seller.email}, 'salesperson', ${owner.id})`;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [item] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'BP-100', 'Brake pad', ${unit.id}, 1000, ${owner.id}, ${owner.id}) returning id`;
  await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', ${owner.id}, ${owner.id})`;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId: item.id, warehouseId: warehouse.id, quantity: "10", value: "6000", userId: owner.id });

  // Opened before there is a logo, and come back to by its tab: it follows the logo saved meanwhile.
  const tab = (name: string) => page.getByRole("link", { name, exact: true }).filter({ visible: true });
  await page.goto("/settings/printing");
  await expect(page.getByTestId("colour-from")).toContainText("The standard colour.");
  await tab("General").click();
  await page.locator('input[type="file"][name="logo"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: await redLogo(page) });
  await expect(page.locator('form:has(input[name="logo"]) input[name="logoAccent"]')).not.toHaveValue("");
  await save(page);

  await tab("Printing").click();
  await expect(page.getByTestId("colour-from")).toHaveText("Taken from your logo.");
  await save(page);
  await page.reload();
  await expect(page.getByTestId("colour-from")).toHaveText("Taken from your logo.");
  // A shade of the logo's red, whatever the exact figure.
  const [red, green, blue] = (await page.getByLabel("Colour", { exact: true }).inputValue()).match(/[0-9a-f]{2}/g)!.map((part) => parseInt(part, 16));
  expect(red).toBeGreaterThan(150);
  expect(Math.max(green, blue)).toBeLessThan(80);
});

test("the owner fills in the letterhead and chooses Classic, and the preview follows", async ({ page }) => {
  await signIn(page, owner);
  await page.goto("/settings/printing");
  const preview = page.getByTestId("template-preview");
  await expect(page.getByRole("radio", { name: "Modern" })).toBeChecked();
  await expect(preview.getByRole("columnheader", { name: "Net rate" })).toHaveCount(0);

  await page.getByLabel("Address", { exact: true }).fill("Shop 4, Main Market");
  await page.getByLabel("Phone numbers", { exact: true }).fill("0300 0000000");
  await page.getByLabel("Bank account details", { exact: true }).fill("Sample Bank");
  await page.getByLabel("Terms and conditions", { exact: true }).fill("Goods once sold are not taken back.");
  await page.getByLabel("Name 1", { exact: true }).fill("Asif");
  await page.getByLabel("Label 1", { exact: true }).fill("Approved");
  await page.getByRole("radio", { name: "Receipt" }).check();
  await expect(preview.getByTestId("print-receipt")).toBeVisible();
  await page.getByRole("radio", { name: "Classic" }).check();
  await expect(preview.getByRole("columnheader", { name: "Net rate" })).toBeVisible();
  await expect(preview).toContainText("Shop 4, Main Market");
  await expect(preview.getByTestId("print-balance")).toBeVisible();
  await page.getByLabel("Show previous balance on invoices").uncheck();
  await expect(preview.getByTestId("print-balance")).toHaveCount(0);
  await page.getByLabel("Show previous balance on invoices").check();
  await save(page);

  await page.reload();
  await expect(page.getByRole("radio", { name: "Classic" })).toBeChecked();
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue("Shop 4, Main Market");
});

test("a salesperson takes an order, and has no way in to the template", async ({ page }) => {
  await signIn(page, seller);
  await page.goto("/settings/printing");
  await expect(page.getByText("Only an owner or an auditor can open these settings.")).toBeVisible();
  orderId = await takeOrder(page, "1", "SO-2627-00001");
});

test("an invoice prints in the chosen template, with what the customer owed before it", async ({ page }) => {
  await signIn(page, owner);
  await invoice(page, await takeOrder(page, "2", "SO-2627-00002"), "SI-2627-00001");
  invoiceId = await invoice(page, orderId, "SI-2627-00002");

  await page.goto(`/print/sales/${invoiceId}`);
  await expect(page.getByTestId("print-header")).toContainText("Shop 4, Main Market");
  await expect(page.getByTestId("print-header")).toContainText("0300 0000000");
  await expect(page.getByRole("table", { name: "Lines" }).locator("thead th")).toHaveText(["Quantity", "Product name", "Price", "Percent", "Net rate", "Amount"]);
  await expect(page.getByTestId("print-total")).toHaveText("1,000.00");
  await expect(page.getByTestId("print-previous")).toContainText("2,000.00");
  await expect(page.getByTestId("print-balance")).toContainText("3,000.00");
  await expect(page.getByTestId("print-bank")).toContainText("Sample Bank");
  await expect(page.getByTestId("print-terms")).toContainText("Goods once sold are not taken back.");
  await expect(page.getByTestId("print-signatures")).toContainText("Asif");

  // The other three, each on paper and as a PDF.
  for (const template of ["modern", "plain", "receipt"]) {
    await sql`update public.print_settings set template = ${template} where tenant_id = ${tenantId}`;
    await page.goto(`/print/sales/${invoiceId}`);
    await expect(page.getByTestId("print-number"), template).toHaveText("SI-2627-00002");
    await expect(page.getByTestId("print-balance"), template).toContainText("3,000.00");
    await expect(page.getByTestId("print-receipt")).toHaveCount(template === "receipt" ? 1 : 0);
    const response = await page.request.get(`/print/sales/${invoiceId}/pdf`);
    expect(response.status(), template).toBe(200);
    expect(Buffer.from(await response.body()).toString("latin1").startsWith("%PDF-")).toBe(true);
  }
});

test("the salesperson prints the same invoice without the customer's balance", async ({ page }) => {
  await signIn(page, seller);
  await page.goto(`/print/sales/${invoiceId}`);
  await expect(page.getByTestId("print-total")).toHaveText("1,000.00");
  await expect(page.getByTestId("print-previous")).toHaveCount(0);
  await expect(page.getByTestId("print-balance")).toHaveCount(0);
});
