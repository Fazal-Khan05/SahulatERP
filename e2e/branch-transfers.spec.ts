import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch E on screen: the owner sends goods from the first branch's warehouse to Lahore's; they
// are on the way until Lahore's warehouse, which sees no cost, receives them. What each step
// posts, and that the books agree branch by branch, is tested against the database in
// src/modules/branch-transfers.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let keeper: TestUser;
let tenantId: string;
let mainName: string;
let transferUrl: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("bt-owner", { canCreateCompany: true });
  keeper = await createUser("bt-lahore-keeper", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const stock = async (code: string, warehouse: string) => {
  const [row] = await sql`
    select b.quantity::text, b.value::text from public.stock_balances b
    join public.items i on i.id = b.item_id join public.warehouses w on w.id = b.warehouse_id
    where b.tenant_id = ${tenantId} and i.code = ${code} and w.name = ${warehouse}`;
  return row ? `${Number(row.quantity)} worth ${Number(row.value)}` : "none";
};
const journals = async () =>
  (
    await sql<{ line: string }[]>`
      select j.source_type || ' ' || b.name || ' ' || a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line
      from public.journals j join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      join public.branches b on b.id = j.branch_id
      where j.tenant_id = ${tenantId} and j.source_type like 'stock_branch_%' order by j.created_at, l.line_no`
  ).map((row) => row.line);

async function fillLine(page: Page, row: number, code: string, quantity: string, cost?: string) {
  await shown(page.getByLabel(`Item code, line ${row}`, { exact: true })).fill(code);
  await shown(page.getByLabel(`Quantity, line ${row}`, { exact: true })).fill(quantity);
  if (cost !== undefined) await shown(page.getByLabel(`Cost of one, line ${row}`, { exact: true })).fill(cost);
}

test("the owner sends goods to Lahore: they leave at cost and are on the way", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Branch Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  const [main] = await sql<{ name: string; branch_name: string }[]>`select w.name, b.name as branch_name from public.warehouses w join public.branches b on b.id = w.branch_id where w.tenant_id = ${tenantId}`;
  mainName = main.name;
  const [lahore] = await sql<{ id: string }[]>`insert into public.branches (tenant_id, name, created_by) values (${tenantId}, 'Lahore', ${owner.id}) returning id`;
  await sql`insert into public.warehouses (tenant_id, branch_id, name, created_by) values (${tenantId}, ${lahore.id}, 'Lahore store', ${owner.id})`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, branch_ids, created_by) values (${tenantId}, ${keeper.id}, ${keeper.email}, 'warehouse_manager', ${[lahore.id]}, ${owner.id})`;
  const [unit] = await sql`insert into public.units (tenant_id, code, name, created_by) values (${tenantId}, 'pc', 'Piece', ${owner.id}) returning id`;
  await sql`insert into public.items (tenant_id, code, name, base_unit_id, default_price, created_by, updated_by) values (${tenantId}, 'HL-1', 'Helmet', ${unit.id}, 1000, ${owner.id}, ${owner.id})`;

  // Opening stock in the first branch, the app's own way.
  await page.goto("/stock/adjustments/new?kind=opening");
  await page.getByLabel("Warehouse", { exact: true }).first().selectOption({ label: mainName });
  await fillLine(page, 1, "HL-1", "10", "600");
  await page.getByRole("button", { name: "Post opening stock" }).click();
  await expect(page.getByRole("heading", { name: "SA-2627-00001" })).toBeVisible();

  await page.goto("/stock/transfers");
  await expect(page.getByRole("heading", { name: "Between branches" })).toBeVisible();
  await page.getByRole("link", { name: "Send to another branch" }).click();
  await expect(page.getByRole("heading", { name: "Send to another branch" })).toBeVisible();
  await page.getByLabel("From warehouse").selectOption({ label: `${mainName} (${main.branch_name})` });
  // Two warehouses of one branch are an ordinary transfer: Lahore is the only other branch here.
  await page.getByLabel("To warehouse").selectOption({ label: "Lahore store (Lahore)" });
  await page.getByLabel("Note", { exact: true }).fill("Lorry LES-1234");
  await fillLine(page, 1, "HL-1", "40");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(visible(page, "form-error")).toContainText("There is not enough in stock");
  expect(await stock("HL-1", mainName)).toBe("10 worth 6000");
  await fillLine(page, 1, "HL-1", "4");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("heading", { name: "BT-2627-00001" })).toBeVisible();
  transferUrl = new URL(page.url()).pathname;
  await expect(visible(page, "document-status")).toHaveText("On the way");
  // The owner sees what the goods are worth.
  await expect(page.getByText("2,400.00").first()).toBeVisible();
  expect(await stock("HL-1", mainName)).toBe("6 worth 3600");
  expect(await stock("HL-1", "Lahore store")).toBe("none");
  expect(await journals()).toEqual([`stock_branch_transfer ${main.branch_name} 1320 2400 0`, `stock_branch_transfer ${main.branch_name} 1300 0 2400`]);
});

test("Lahore's warehouse receives the goods, without seeing what they cost", async ({ page }) => {
  await signIn(page, keeper);
  await page.goto("/stock/transfers");
  const list = page.getByRole("table", { name: "Transfers between branches" });
  await expect(list.locator("tbody tr").first()).toContainText("To receive");
  // Lahore's warehouse sends only from Lahore: no button would let it send Karachi's goods.
  await list.getByRole("link", { name: "BT-2627-00001" }).click();
  await expect(page).toHaveURL(new RegExp(`${transferUrl}$`));
  await expect(page.getByText("2,400.00")).toHaveCount(0);
  await page.getByRole("button", { name: "Receive" }).click();
  await expect(visible(page, "document-status")).toHaveText("Received");
  await expect(page.getByRole("button", { name: "Receive" })).toHaveCount(0);
  expect(await stock("HL-1", "Lahore store")).toBe("4 worth 2400");
  expect((await journals()).slice(2)).toEqual(["stock_branch_receipt Lahore 1300 2400 0", "stock_branch_receipt Lahore 1320 0 2400"]);
  // And Lahore's stock screen shows it.
  await page.goto("/stock");
  await expect(page.getByRole("table", { name: "Stock on hand" }).locator("tbody tr").filter({ hasText: "HL-1" })).toContainText("Lahore store");
});
