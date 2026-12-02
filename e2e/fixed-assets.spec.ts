import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { enterAs } from "../tests/support/identity";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Fixed assets on screen (batch G): the accountant sets up the usual categories, puts a van bought
// with money out on the register, runs July's depreciation, sells the van with a loss, and reads
// the register report against the books. What each posts and what the database refuses are
// tested in src/modules/fixed-assets.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let accountant: TestUser;
let tenantId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("assets-owner", { canCreateCompany: true });
  accountant = await createUser("assets-accountant", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });
const label = (page: Page, text: string) => shown(page.getByLabel(text, { exact: true }));
const tab = (page: Page, name: string) => shown(page.getByRole("navigation", { name: "Fixed assets" })).getByRole("link", { name, exact: true });
const journal = async (number: string) =>
  (
    await sql<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id = ${tenantId} and j.document_number = ${number} order by l.line_no`
  ).map((row) => row.line);

test("the accountant registers a van, depreciates it, sells it, and reads the register", async ({ page: start, browser }) => {
  await signIn(start, owner);
  await createCompany(start, "E2E Asset Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${accountant.id}, ${accountant.email}, 'accountant', ${owner.id})`;
  // Capital into cash, and a van paid for with money out.
  await sql.begin(async (tx) => {
    await enterAs(tx, owner.id, tenantId);
    const code = (c: string) => tx`select id from public.accounts where tenant_id = ${tenantId} and code = ${c}`;
    const [cash] = await code("1111");
    const [capital] = await code("3100");
    const [vehicles] = await code("1530");
    await tx`select app.record_money_in_out(null, 'in', '2026-07-01', ${cash.id}, ${capital.id}, 2000000, 'The owner', null, null)`;
    await tx`select app.record_money_in_out(null, 'out', '2026-07-10', ${cash.id}, ${vehicles.id}, 1200000, 'Suzuki dealer', null, null)`;
  });

  const page = await (await browser.newContext()).newPage();
  await signIn(page, accountant);
  await shown(page.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Fixed assets" }).click();
  await expect(page.getByRole("heading", { name: "Fixed assets", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Set up categories" }).click();
  await page.getByRole("button", { name: "Add the usual three" }).click();
  await expect(page.getByText("Added 3.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Asset categories" })).toContainText("Vehicles");

  // The van waits for the register; it goes on with its life and what it will be worth.
  await tab(page, "Assets").click();
  const waiting = page.getByRole("table", { name: "Waiting for the register" });
  await expect(waiting).toContainText("Money out MO-2627-00001");
  await expect(waiting).toContainText("12,00,000.00");
  await waiting.getByRole("link", { name: "Put on the register" }).click();
  await label(page, "Name").fill("Suzuki Bolan");
  await expect(label(page, "Category")).toHaveValue(/.+/);
  await label(page, "Useful life (months)").fill("60");
  await label(page, "Worth at the end").fill("120000");
  await page.getByRole("button", { name: "Put on the register" }).click();
  await expect(page.getByRole("heading", { name: "Suzuki Bolan" })).toBeVisible();
  await expect(page.getByTestId("asset-accumulated")).toHaveText("0.00");

  // July's depreciation: (1,200,000 - 120,000) / 60 = 18,000.
  await page.goto("/fixed-assets/depreciation");
  await label(page, "Month").selectOption({ label: "July 2026" });
  await page.getByRole("button", { name: "Run depreciation" }).click();
  await expect(page.getByText("Posted as DP-2627-00001.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Journal DP-2627-00001" })).toContainText("5320 Depreciation");
  expect(await journal("DP-2627-00001")).toEqual(["5320 18000 0", "1590 0 18000"]);

  // Sold in August for 1,150,000 into cash: a loss of 32,000.
  await page.goto("/fixed-assets");
  await page.getByRole("link", { name: "Suzuki Bolan" }).click();
  await expect(page.getByTestId("asset-accumulated")).toHaveText("18,000.00");
  await label(page, "Date").fill("2026-08-15");
  await label(page, "Sold for").fill("1150000");
  await label(page, "Into").selectOption({ label: "1111 Cash in hand" });
  await page.getByRole("button", { name: "Record" }).click();
  await expect(page.getByTestId("asset-disposal")).toContainText("a loss of 32,000.00");
  expect(await journal("AD-2627-00001")).toEqual(["1590 18000 0", "1111 1150000 0", "4210 32000 0", "1530 0 1200000"]);

  // The register as at the end of July holds the van and agrees with the books; today it is gone.
  await page.goto("/fixed-assets");
  await tab(page, "Register report").click();
  await label(page, "As at").fill("2026-07-31");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page.getByRole("table", { name: "Fixed asset register" })).toContainText("Suzuki Bolan");
  await expect(page.getByTestId("register-total")).toContainText("11,82,000.00");
  await expect(page.getByTestId("register-difference")).toContainText("Difference (ledger less register)0.000.00");
  await page.goto("/fixed-assets/register");
  await expect(page.getByText("No asset in use on that day.")).toBeVisible();
  // It is on the Reports page too.
  await page.goto("/reports");
  await expect(page.getByRole("link", { name: "Fixed asset register" })).toBeVisible();
});
