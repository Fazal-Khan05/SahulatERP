import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { seedStock } from "../tests/support/stock";
import type { AreaLimits } from "../src/modules/tenant/areas";
import { createUser, directClient, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// One person's own permissions and the photos kept in the file store: the signed receipt of a
// delivery follows Sales, the receipt of an expense follows Cash, bank and expenses. Each is asked
// for in both ways there are: at the app's address, and from the file store directly with the
// person's own sign-in. Needs a real file store. The choices are written straight to the
// membership here; the screen that makes them is in permissions.spec.ts, and the rules are tested
// against the database in src/modules/tenant/access.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let storekeeper: TestUser;
let manager: TestUser;
let accountant: TestUser;
let auditor: TestUser;
let tenantId: string;
let noteId: string;
let picture: Buffer;

type Kept = { id: string; file_id: string; key: string };

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("photos-owner", { canCreateCompany: true });
  storekeeper = await createUser("photos-store", { canCreateCompany: false });
  manager = await createUser("photos-manager", { canCreateCompany: false });
  accountant = await createUser("photos-accountant", { canCreateCompany: false });
  auditor = await createUser("photos-auditor", { canCreateCompany: false });
});
test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const photoForm = (page: Page) => shown(page.getByRole("form", { name: "Signed receipt photo" }));
const upload = () => ({ name: "photo.png", mimeType: "image/png", buffer: picture });

async function pageOf(browser: Browser, user: TestUser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, user);
  return page;
}
/** What the owner chose for a person: only the areas lowered, or null for no choices. */
async function choose(user: TestUser, limits: AreaLimits | null) {
  const changed = await sql`update public.memberships set area_limits = ${limits === null ? null : sql.json(limits)} where tenant_id = ${tenantId} and user_id = ${user.id} returning 1`;
  expect(changed).toHaveLength(1);
}
const deliveryPhoto = async () =>
  (await sql<Kept[]>`select r.id, r.file_id, f.storage_key as key from public.delivery_receipts r join public.files f on f.id = r.file_id where r.document_id = ${noteId} and r.removed_at is null`)[0];
const status = async (page: Page, address: string) => (await page.request.get(address, { maxRedirects: 0 })).status();

/** Asks the file store itself, past the app, with a new sign-in of the person's own. */
async function fromStore(user: TestUser, kept: Kept) {
  const bucket = (await directClient(user)).storage.from("files");
  const [link, bytes, list] = [await bucket.createSignedUrl(kept.key, 30), await bucket.download(kept.key), await bucket.list(tenantId)];
  return { link: link.error === null, bytes: bytes.error === null, listed: (list.data ?? []).some((file) => file.name === kept.file_id) };
}
const OPENS = { link: true, bytes: true, listed: true };
const REFUSED = { link: false, bytes: false, listed: false };

test("a storekeeper keeps the photo of a posted delivery", async ({ page, browser }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Photos Traders");
  [{ id: tenantId }] = await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`;
  for (const [user, role] of [[storekeeper, "warehouse_manager"], [manager, "sales_manager"], [accountant, "accountant"], [auditor, "auditor"]] as const) {
    await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${user.id}, ${user.email}, ${role}, ${owner.id})`;
  }
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  const [item] = await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'BP-100', 'Brake pad', ${unit.id}, 1000, ${owner.id}, ${owner.id}) returning id`;
  await sql`insert into public.customers (tenant_id, name, code, created_by, updated_by) values (${tenantId}, 'Khan Autos', 'C-001', ${owner.id}, ${owner.id})`;
  const [warehouse] = await sql`select id from public.warehouses where tenant_id = ${tenantId}`;
  await seedStock(sql, { tenantId, itemId: item.id, warehouseId: warehouse.id, quantity: "10", value: "6000", userId: owner.id });

  await page.goto("/sales/new?kind=order");
  for (const [name, code] of [["Customer", "C-001"], ["Item, line 1", "BP-100"]]) {
    const picked = page.getByRole("combobox", { name, exact: true });
    await picked.fill(code);
    await picked.press("Tab");
    await expect(picked).toHaveAttribute("data-picked", "true");
  }
  await page.getByLabel("Quantity, line 1", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Submit order" }).click();
  await expect(page.getByRole("heading", { name: "SO-2627-00001" })).toBeVisible();
  await page.getByRole("button", { name: "Make a delivery note" }).click();
  await expect(page.getByRole("heading", { name: "Draft delivery note" })).toBeVisible();
  await page.getByRole("button", { name: "Post delivery note" }).click();
  await expect(page.getByRole("heading", { name: "DN-2627-00001" })).toBeVisible();
  noteId = page.url().split("/").pop()!;

  picture = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [400, 300];
      const pen = canvas.getContext("2d")!;
      pen.fillStyle = "#fff";
      pen.fillRect(0, 0, 400, 300);
      pen.fillStyle = "#123";
      pen.fillText("Received in good order", 40, 80);
      return canvas.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  const store = await pageOf(browser, storekeeper);
  await store.goto(`/sales/${noteId}`);
  await photoForm(store).getByLabel("Photo of the signed receipt").setInputFiles(upload());
  await photoForm(store).getByRole("button", { name: "Keep this photo" }).click();
  await expect(shown(store.getByTestId("receipt-photo"))).toBeVisible();
  await store.context().close();
});

test("without Sales nobody opens it, by the app's address or from the file store", async ({ browser }) => {
  const kept = await deliveryPhoto();
  for (const user of [manager, auditor]) {
    const theirs = await pageOf(browser, user);
    // With no choices it opens in both ways, so what is refused below is refused by the choice.
    expect(await status(theirs, `/sales/receipts/${kept.id}`), user.email).toBe(200);
    expect(await fromStore(user, kept), user.email).toEqual(OPENS);
    await choose(user, { sales: "none" });
    expect(await status(theirs, `/sales/receipts/${kept.id}`), user.email).toBe(404);
    expect(await fromStore(user, kept), user.email).toEqual(REFUSED);
    await theirs.context().close();
  }
});

test("with Sales to view only it opens, and is neither replaced nor removed", async ({ browser }) => {
  const kept = await deliveryPhoto();
  await choose(manager, null);
  const theirs = await pageOf(browser, manager);
  // A page opened while it was still allowed keeps its buttons. Pressed after, they are refused.
  await theirs.goto(`/sales/${noteId}`);
  await photoForm(theirs).getByLabel("Another photo").setInputFiles(upload());
  await choose(manager, { sales: "view" });
  await photoForm(theirs).getByRole("button", { name: "Replace the photo" }).click();
  await expect(photoForm(theirs).getByTestId("form-error")).toHaveText("Your role does not manage deliveries.");
  await shown(theirs.getByText("Remove this photo")).click();
  await shown(theirs.getByRole("button", { name: "Remove photo" })).click();
  await expect(shown(theirs.locator("details")).getByTestId("form-error")).toHaveText("Your role does not manage deliveries.");
  expect(await deliveryPhoto()).toEqual(kept);

  // Opened again, the page shows the photo and offers neither.
  await theirs.goto(`/sales/${noteId}`);
  await expect(shown(theirs.getByTestId("receipt-photo"))).toBeVisible();
  await expect(photoForm(theirs)).toHaveCount(0);
  await expect(theirs.getByText("Remove this photo")).toHaveCount(0);
  expect(await status(theirs, `/sales/receipts/${kept.id}`)).toBe(200);
  expect(await fromStore(manager, kept)).toEqual(OPENS);
  await theirs.context().close();

  // Nor in the file store itself: not written over, not removed, and nothing new put beside it.
  const bucket = (await directClient(manager)).storage.from("files");
  expect((await bucket.upload(kept.key, picture, { contentType: "image/png", upsert: true })).error).not.toBeNull();
  expect((await bucket.upload(`${tenantId}/smuggled-by-${manager.id}`, picture, { contentType: "image/png" })).error).not.toBeNull();
  await bucket.remove([kept.key]);
  expect(await fromStore(owner, kept)).toEqual(OPENS);
});

test("whoever brought the photo loses it with Sales", async ({ browser }) => {
  const first = await deliveryPhoto();
  const store = await pageOf(browser, storekeeper);
  expect(await status(store, `/sales/receipts/${first.id}`)).toBe(200);
  await choose(storekeeper, { sales: "none" });
  expect(await status(store, `/sales/receipts/${first.id}`)).toBe(404);
  expect(await fromStore(storekeeper, first)).toEqual(REFUSED);
  await store.context().close();

  // An accountant without Sales may still bring files, for expenses. That does not open this one.
  const books = await pageOf(browser, accountant);
  await books.goto(`/sales/${noteId}`);
  await photoForm(books).getByLabel("Another photo").setInputFiles(upload());
  await photoForm(books).getByRole("button", { name: "Replace the photo" }).click();
  await expect(photoForm(books)).toContainText("The photo is kept.");
  const second = await deliveryPhoto();
  expect(second.id).not.toBe(first.id);
  expect(await status(books, `/sales/receipts/${second.id}`)).toBe(200);
  expect(await fromStore(accountant, second)).toEqual(OPENS);
  await choose(accountant, { sales: "none" });
  expect(await status(books, `/sales/receipts/${second.id}`)).toBe(404);
  expect(await fromStore(accountant, second)).toEqual(REFUSED);
  await books.context().close();
});

test("the receipt of an expense follows Cash, bank and expenses in the same way", async ({ browser }) => {
  await choose(accountant, null);
  await choose(auditor, null);
  const books = await pageOf(browser, accountant);
  const [repairs] = await sql<{ name: string }[]>`select name from public.accounts where tenant_id = ${tenantId} and code = '5270'`;
  await books.goto("/daily-expenses");
  await shown(books.getByLabel("What for", { exact: true })).selectOption({ label: repairs.name });
  await shown(books.getByLabel("Amount (Rs)", { exact: true })).fill("850");
  await shown(books.getByLabel("Receipt (optional)", { exact: true })).setInputFiles(upload());
  await books.getByRole("button", { name: "Add expense" }).click();
  await expect(shown(books.getByTestId("quick-added"))).toContainText("Its receipt is kept with it.");
  const receipts = () => sql<(Kept & { expense_id: string })[]>`select r.id, r.file_id, r.expense_id, f.storage_key as key from public.expense_receipts r join public.files f on f.id = r.file_id where r.tenant_id = ${tenantId}`;
  const [kept] = await receipts();
  const address = `/daily-expenses/receipts/${kept.id}`;

  // Someone else: the auditor, before and after.
  const audit = await pageOf(browser, auditor);
  expect(await status(audit, address)).toBe(302);
  expect(await fromStore(auditor, kept)).toEqual(OPENS);
  await choose(auditor, { cash_bank: "none" });
  expect(await status(audit, address)).toBe(404);
  expect(await fromStore(auditor, kept)).toEqual(REFUSED);
  await audit.context().close();

  // The one who brought it: with view only it opens, and no other is added, from an old page either.
  await books.goto(`/cash-bank/expenses/${kept.expense_id}`);
  await shown(books.getByLabel("Add a receipt", { exact: true })).setInputFiles(upload());
  await choose(accountant, { cash_bank: "view" });
  await books.getByRole("button", { name: "Keep with this expense" }).click();
  await expect(shown(books.getByTestId("receipts")).getByTestId("form-error")).toBeVisible();
  expect(await receipts()).toHaveLength(1);
  await books.goto(`/cash-bank/expenses/${kept.expense_id}`);
  await expect(shown(books.getByTestId("receipts")).getByRole("link", { name: "photo.png" })).toBeVisible();
  await expect(books.getByRole("button", { name: "Keep with this expense" })).toHaveCount(0);
  expect(await status(books, address)).toBe(302);
  expect(await fromStore(accountant, kept)).toEqual(OPENS);
  // And without the area it does not, though an accountant with Sales may still bring files.
  await choose(accountant, { cash_bank: "none" });
  expect(await status(books, address)).toBe(404);
  expect(await fromStore(accountant, kept)).toEqual(REFUSED);
  await books.context().close();
});
