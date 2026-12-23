import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Payments received on screen: an owner takes cash from one customer and a cheque from another,
// and one receipt entered by mistake is cancelled. The report shows the cash as received and the
// cheque on its own until it clears, by day, month, year and customer; a row opens on its
// payments and a payment on its receipt; one is downloaded and one printed. A salesperson has no
// way in. That every grouping agrees with the journals is tested against the database in
// src/modules/payments-received.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let seller: TestUser;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("received-owner", { canCreateCompany: true });
  seller = await createUser("received-seller", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

// A page visited earlier stays in the document, hidden: only what is on screen is looked at.
const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const rows = (page: Page) => shown(page.getByRole("table", { name: /^Payments received/ })).locator("tbody tr");
const view = (page: Page, name: string) => shown(page.getByRole("navigation", { name: "Show payments" })).getByRole("link", { name });

/** A posted receipt from a customer; ends on it. */
async function receive(page: Page, customer: string, amount: string, cheque?: string) {
  await page.goto(`/receipts/new?q=${customer}`);
  await page.getByRole("list", { name: "Customers found" }).getByRole("link").click();
  if (cheque) {
    await page.getByLabel("How it came").selectOption({ label: "Cheque" });
    await page.getByLabel("Cheque number").fill(cheque);
    await page.getByLabel("Bank it is drawn on").fill("Meezan Bank");
  }
  await page.getByLabel("Amount received").fill(amount);
  await page.getByRole("button", { name: "Post receipt" }).click();
  await expect(shown(page.getByRole("heading", { name: /^RC-2627-/ }))).toBeVisible();
}

test("an owner reads what was received, by day, month, year and customer", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Payments Received");
  const [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${seller.id}, ${seller.email}, 'salesperson', ${owner.id})`;
  await sql`insert into public.customers (tenant_id, name, code, credit_days, created_by, updated_by) values
    (${tenantId}, 'Khan Autos', 'C-001', 30, ${owner.id}, ${owner.id}), (${tenantId}, 'Bilal Traders', 'C-002', 30, ${owner.id}, ${owner.id})`;
  await sql`insert into public.accounts (tenant_id, parent_id, code, name, type, is_group, control_type, created_by)
    select ${tenantId}, a.id, '1121', 'HBL current account', 'asset', false, 'bank', ${owner.id} from public.accounts a where a.tenant_id = ${tenantId} and a.code = '1120'`;
  await receive(page, "C-001", "3000");
  await receive(page, "C-001", "8000");
  await shown(page.getByLabel("Why it is cancelled")).fill("Entered twice");
  await page.getByRole("button", { name: "Cancel receipt" }).click();
  await expect(visible(page, "document-status")).toHaveText("Cancelled");
  await receive(page, "C-002", "5000", "00451872");

  // From the Receipts screens, and listed on the Reports page.
  await page.goto("/reports");
  await expect(page.getByRole("list", { name: "Receivables" }).getByRole("link", { name: "Payments received" })).toHaveAttribute("href", "/receipts/received");
  await page.goto("/receipts");
  await shown(page.getByRole("navigation", { name: "Receipts" })).getByRole("link", { name: "Payments received" }).click();
  await expect(shown(page.getByRole("heading", { name: "Payments received" }))).toBeVisible();

  // Today: the cash counts, the cheque stands on its own, the cancelled receipt is in no figure.
  await expect(visible(page, "received-total")).toHaveText("3,000.00");
  await expect(visible(page, "received-count")).toHaveText("1");
  await expect(visible(page, "received-waiting")).toHaveText("5,000.00");
  await expect(visible(page, "counting-rule")).toContainText("Bounced cheques and cancelled receipts are not counted.");
  await expect(shown(page.getByText("1 receipt that was cancelled or whose cheque bounced, for 8,000.00"))).toBeVisible();
  await expect(rows(page)).toHaveCount(2);

  // The day opens on its two payments, and a payment on its receipt.
  await rows(page).first().getByRole("link").click();
  await expect(shown(page.getByRole("heading", { name: /^Payments received on / }))).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).filter({ hasText: "Bilal Traders" })).toContainText("Cheque, in hand");
  await rows(page).filter({ hasText: "Khan Autos" }).getByRole("link").click();
  await expect(shown(page.getByRole("heading", { name: "RC-2627-00001" }))).toBeVisible();

  // The cheque clears: it is received now, and nothing is waiting.
  await page.goto("/receipts/cheques");
  await shown(page.getByRole("table", { name: "Cheques" })).getByRole("link", { name: "RC-2627-00003" }).click();
  await page.getByLabel("Bank account it was deposited in").selectOption({ label: "1121 HBL current account" });
  await page.getByRole("button", { name: "Mark as deposited" }).click();
  await expect(visible(page, "cheque-stage")).toContainText("Deposited");
  await page.getByRole("button", { name: "Mark as cleared" }).click();
  await expect(visible(page, "cheque-stage")).toContainText("Cleared");
  await page.goto("/receipts/received");
  for (const name of ["Monthly", "Yearly"]) {
    await view(page, name).click();
    await expect(view(page, name)).toHaveAttribute("aria-current", "page");
    await expect(rows(page).last()).toContainText("8,000.00");
    await expect(visible(page, "received-waiting")).toHaveText("0.00");
  }

  // By customer, the largest first; one opens on their payments, and Back returns to the same period.
  await view(page, "By customer").click();
  await expect(rows(page).nth(0)).toContainText("Bilal Traders");
  await expect(rows(page).nth(0)).toContainText("5,000.00");
  await expect(rows(page).nth(1)).toContainText("Khan Autos");
  await shown(page.getByLabel("Customer name or code")).fill("khan");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(visible(page, "received-total")).toHaveText("3,000.00");
  await rows(page).first().getByRole("link").click();
  await expect(shown(page.getByRole("heading", { name: "Payments received from Khan Autos (C-001)" }))).toBeVisible();
  await expect(rows(page).first()).toContainText("RC-2627-00001");
  await shown(page.getByRole("link", { name: "Back to by customer" })).click();
  await expect(shown(page.getByLabel("Customer name or code"))).toHaveValue("khan");

  // Files, and the letterhead.
  const csv = await page.request.get("/receipts/received/export?view=customer&format=csv");
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain("C-002,Bilal Traders,1,5000.00");
  const sheet = await page.request.get("/receipts/received/export?view=day&format=xlsx");
  expect(sheet.headers()["content-type"]).toContain("spreadsheetml");
  await shown(page.getByRole("link", { name: "Print" })).click();
  await expect(page.getByTestId("print-header")).toContainText("E2E Payments Received");
  await expect(shown(page.getByRole("heading", { name: "Payments received by customer" }))).toBeVisible();
  await expect(rows(page).first()).toContainText("Khan Autos");
});

test("a salesperson has no way in", async ({ page }) => {
  await signIn(page, seller);
  await page.goto("/receipts/received");
  await expect(page.getByText("Your role does not include receipts.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  expect((await page.request.get("/receipts/received/export?view=day&format=csv")).status()).toBe(404);
  // The printed page is streamed, so a refusal there is a page with nothing on it, not a status.
  expect(await (await page.request.get("/print/payments-received")).text()).not.toContain("Khan Autos");
});
