import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Documents for a customer on screen: the photo of a signed delivery receipt is kept with the
// delivery note, seen, replaced and removed; an invoice's full PDF takes the invoice, the
// customer's ledger and that photo, any of them left out; and the ledger is downloaded from the
// customer's own page and their statement. Who may do what, and what the PDFs say, are tested in
// src/modules/customer-documents/customer-documents.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let seller: TestUser;
let storekeeper: TestUser;
let branchManager: TestUser;
let tenantId: string;
let customerId: string;
let noteId: string;
let invoiceId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("documents-owner", { canCreateCompany: true });
  seller = await createUser("documents-seller", { canCreateCompany: false });
  storekeeper = await createUser("documents-store", { canCreateCompany: false });
  branchManager = await createUser("documents-branch", { canCreateCompany: false });
});
test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const fullForm = (page: Page) => shown(page.getByRole("form", { name: "Full PDF" }));
const photoForm = (page: Page) => shown(page.getByRole("form", { name: "Signed receipt photo" }));

/** A photo as a phone makes it: larger than is worth sending, wider than it is tall. */
async function phonePhoto(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [2400, 1800];
    const pen = canvas.getContext("2d")!;
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, 2400, 1800);
    pen.fillStyle = "#123";
    pen.font = "120px sans-serif";
    pen.fillText("Received in good order", 200, 400);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  return Buffer.from(base64, "base64");
}
const pagesOf = async (page: Page, address: string) => {
  const response = await page.request.get(address);
  expect(response.status(), address).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/pdf");
  return (Buffer.from(await response.body()).toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
};
async function downloads(page: Page, press: Locator): Promise<{ name: string; from: string }> {
  const download = page.waitForEvent("download");
  await press.click();
  const file = await download;
  return { name: file.suggestedFilename(), from: file.url() };
}

test("a delivery is posted and invoiced, and its full PDF is ready before any receipt is uploaded", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Documents Traders");
  [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${seller.id}, ${seller.email}, 'salesperson', ${owner.id}), (${tenantId}, ${storekeeper.id}, ${storekeeper.email}, 'warehouse_manager', ${owner.id})`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, branch_ids, created_by) select ${tenantId}, ${branchManager.id}, ${branchManager.email}, 'sales_manager', array_agg(id), ${owner.id} from public.branches where tenant_id = ${tenantId}`;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [item] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'BP-100', 'Brake pad', ${unit.id}, 1000, ${owner.id}, ${owner.id}) returning id`;
  const [customer] = await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', ${owner.id}, ${owner.id}) returning id`;
  customerId = customer.id;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId: item.id, warehouseId: warehouse.id, quantity: "10", value: "6000", userId: owner.id });

  await page.goto("/sales/new?kind=order");
  const picked = page.getByRole("combobox", { name: "Customer", exact: true });
  await picked.fill("C-001");
  await picked.press("Tab");
  await expect(picked).toHaveAttribute("data-picked", "true");
  const line = page.getByRole("combobox", { name: "Item, line 1", exact: true });
  await line.fill("BP-100");
  await line.press("Tab");
  await expect(line).toHaveAttribute("data-picked", "true");
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByRole("heading", { name: "SO-2627-00001" })).toBeVisible();
  await page.getByRole("button", { name: "Make a delivery note" }).click();
  await expect(page.getByRole("heading", { name: "Draft delivery note" })).toBeVisible();
  // A draft has nothing signed yet.
  await expect(photoForm(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Post delivery note" }).click();
  await expect(page.getByRole("heading", { name: "DN-2627-00001" })).toBeVisible();
  noteId = page.url().split("/").pop()!;
  await expect(photoForm(page)).toBeVisible();
  await page.getByRole("button", { name: "Make a sales invoice" }).click();
  await expect(page.getByRole("heading", { name: "Draft sales invoice" })).toBeVisible();
  invoiceId = page.url().split("/").pop()!;
  await expect(fullForm(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Post invoice" }).click();
  await expect(page.getByRole("heading", { name: "SI-2627-00001" })).toBeVisible();

  const form = fullForm(page);
  await expect(form.getByLabel(/none uploaded yet/)).toBeDisabled();
  await expect(form.getByLabel("Ledger from")).toHaveValue(`${today().slice(0, 8)}01`);
  const file = await downloads(page, form.getByRole("button", { name: "Download full PDF" }));
  expect(file.name).toBe("SI-2627-00001-full.pdf");
  expect(await pagesOf(page, file.from)).toBe(2);
});

test("the signed receipt is kept from a photo, seen, put in the PDF, replaced and removed", async ({ page }) => {
  // The storekeeper, who is let into the file store for this alone, keeps the first one.
  await signIn(page, storekeeper);
  await page.goto(`/sales/${noteId}`);
  const photo = photoForm(page).getByLabel("Photo of the signed receipt");
  // A PDF is not taken, and the screen says so.
  await expect(photoForm(page)).toContainText("A PDF is not taken");
  await photo.setInputFiles({ name: "receipt.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 x") });
  await photoForm(page).getByRole("button", { name: "Keep this photo" }).click();
  await expect(photoForm(page).getByTestId("form-error")).toContainText("A PDF is not taken here.");

  await photo.setInputFiles({ name: "IMG_2041.png", mimeType: "image/png", buffer: await phonePhoto(page) });
  await photoForm(page).getByRole("button", { name: "Keep this photo" }).click();
  const seen = visible(page, "receipt-photo");
  await expect(seen).toBeVisible();
  // Made smaller in the browser before it was sent.
  await expect.poll(() => seen.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1600);
  const [first] = await sql<{ id: string; content_type: string }[]>`select r.id, f.content_type from public.delivery_receipts r join public.files f on f.id = r.file_id where r.document_id = ${noteId} and r.removed_at is null`;
  expect(first.content_type).toBe("image/jpeg");

  // The invoice shows the owner the same photo, says where it is kept, and puts it in the PDF.
  await page.context().clearCookies();
  await signIn(page, owner);
  await page.goto(`/sales/${invoiceId}`);
  await expect(seen).toBeVisible();
  await expect(shown(page.getByText("Kept with delivery note"))).toBeVisible();
  const form = fullForm(page);
  const whole = await downloads(page, form.getByRole("button", { name: "Download full PDF" }));
  expect(await pagesOf(page, whole.from)).toBe(3);
  // Each part can be left out, and the ledger's dates changed.
  await form.getByLabel("This invoice").uncheck();
  await form.getByRole("button", { name: "This year" }).click();
  await expect(form.getByLabel("Ledger from")).toHaveValue(/-07-01$/);
  const part = await downloads(page, form.getByRole("button", { name: "Download full PDF" }));
  expect(new URL(part.from).searchParams.getAll("part")).toEqual(["ledger", "receipt"]);
  expect(await pagesOf(page, part.from)).toBe(2);
  await form.getByLabel(/customer's ledger/).uncheck();
  await form.getByLabel("The signed delivery receipt").uncheck();
  await expect(form.getByRole("button", { name: "Download full PDF" })).toBeDisabled();

  // Replaced from the invoice, then removed.
  await photoForm(page).getByLabel("Another photo").setInputFiles({ name: "better.png", mimeType: "image/png", buffer: await phonePhoto(page) });
  await photoForm(page).getByRole("button", { name: "Replace the photo" }).click();
  await expect(photoForm(page)).toContainText("The photo is kept.");
  await expect(seen).not.toHaveAttribute("src", `/sales/receipts/${first.id}`);
  expect((await page.request.get(`/sales/receipts/${first.id}`)).status()).toBe(404);
  await shown(page.getByText("Remove this photo")).click();
  await shown(page.getByRole("button", { name: "Remove photo" })).click();
  await expect(seen).toHaveCount(0);
  await expect(photoForm(page).getByRole("button", { name: "Keep this photo" })).toBeVisible();
  await expect(photoForm(page)).not.toContainText("The photo is kept.");
});

test("the ledger is downloaded from the customer's page and their statement", async ({ page }) => {
  await signIn(page, owner);
  await page.goto(`/customers/${customerId}`);
  const card = shown(page.locator("section").filter({ has: page.getByRole("heading", { name: "Customer ledger" }) }));
  for (const [label, from] of [["Today", today()], ["This month", `${today().slice(0, 8)}01`], ["This year", null]] as const) {
    const file = await downloads(page, card.getByRole("link", { name: label, exact: true }));
    expect(file.name).toMatch(new RegExp(`^C-001-${from ?? "\\d{4}-07-01"}-to-${today()}\\.pdf$`));
  }
  await card.getByLabel("From").fill("2026-09-01");
  await card.getByLabel("To").fill("2026-09-30");
  expect((await downloads(page, card.getByRole("button", { name: "Download PDF" }))).name).toBe("C-001-2026-09-01-to-2026-09-30.pdf");

  await card.getByRole("link", { name: "See it on screen" }).click();
  await expect(visible(page, "statement-closing")).toHaveText("2,000.00");
  await shown(page.getByRole("navigation", { name: "Period" })).getByRole("link", { name: "This year" }).click();
  await expect(shown(page.getByLabel("From"))).toHaveValue(/-07-01$/);
  await expect(visible(page, "statement-pdf")).toHaveAttribute("href", /from=\d{4}-07-01/);
});

test("a salesperson is offered no ledger, and no PDF of another's sale", async ({ page }) => {
  await signIn(page, seller);
  await page.goto(`/customers/${customerId}`);
  await expect(page.getByRole("heading", { name: "Khan Autos" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Customer ledger" })).toHaveCount(0);
  expect((await page.request.get(`/print/statement/${customerId}/pdf`)).status()).toBe(404);
  // Another's invoice is not found, whole PDF or not.
  expect((await page.request.get(`/print/sales/${invoiceId}/full`)).status()).toBe(404);
});

test("a member limited to some branches sees the statement of those, and no ledger to give out", async ({ page }) => {
  await signIn(page, branchManager);
  await page.goto(`/recovery/statements?customer=${customerId}`);
  await expect(visible(page, "statement-part")).toBeVisible();
  await expect(visible(page, "statement-pdf")).toHaveCount(0);
  expect((await page.request.get(`/print/statement/${customerId}/pdf`)).status()).toBe(404);
  await page.goto(`/print/statement/${customerId}`);
  await expect(page.getByTestId("statement-closing")).toHaveCount(0);
  await page.goto(`/sales/${invoiceId}`);
  await expect(fullForm(page)).toBeVisible();
  await expect(fullForm(page).getByLabel(/customer's ledger/)).toHaveCount(0);
});
