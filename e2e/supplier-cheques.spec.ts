import { expect, type Locator, type Page } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch C on screen: cheques issued to suppliers. An owner pays a supplier by a post-dated
// cheque, finds it in the register under Purchases, marks it cleared when the bank pays it (and
// bank reconciliation then offers the bank's line), and stops a second cheque, which cancels its
// payment. What each posts is tested against the database in src/modules/supplier-payments.
// Also: Cash and bank's account links open the general ledger.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let tenantId: string;
let bankId: string;

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
const shown = (locator: Locator) => locator.filter({ visible: true });
const visible = (page: Page, testId: string) => shown(page.getByTestId(testId));
const journal = async (where: { number?: string; source?: string }) =>
  (
    await sql<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id = ${tenantId} and (${where.number ?? null}::text is null or j.document_number = ${where.number ?? null})
        and (${where.source ?? null}::text is null or j.source_type = ${where.source ?? null}) order by j.created_at, l.line_no`
  ).map((row) => row.line);

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("batchc-cheques", { canCreateCompany: true });
});

test.afterAll(async () => {
  await sql.end();
});

async function payByCheque(page: Page, number: string, amount: string) {
  await page.goto("/purchases/payments/new");
  await page.getByLabel("Supplier", { exact: true }).selectOption({ label: "Sialkot Gear (S-001)" });
  await page.getByRole("button", { name: "Continue" }).click();
  // Chosen again until the page has loaded what shows the cheque's fields.
  await expect(async () => {
    await page.getByLabel("Paid by").selectOption("cheque");
    await expect(page.getByLabel("Drawn on")).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await page.getByLabel("Drawn on").selectOption({ label: "1121 Meezan current account" });
  await page.getByLabel("Amount paid (rupees)").fill(amount);
  await page.getByLabel("Cheque number").fill(number);
  await page.getByLabel("Date on the cheque").fill(today);
  await page.getByRole("button", { name: "Post payment" }).click();
}

test("a cheque handed over pays the supplier; the bank account moves when the bank pays it", async ({ page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Cheque Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.suppliers (tenant_id, code, name, supplier_type, created_by, updated_by) values (${tenantId}, 'S-001', 'Sialkot Gear', 'aop', ${owner.id}, ${owner.id})`;
  await page.goto("/cash-bank");
  await shown(page.getByLabel("Kind", { exact: true })).selectOption("bank");
  await shown(page.getByLabel("Name", { exact: true })).fill("Meezan current account");
  await page.getByRole("button", { name: "Add account" }).click();
  await expect(page.getByRole("table", { name: "Cash and bank accounts" })).toContainText("Meezan current account");
  bankId = (await sql<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantId} and code = '1121'`)[0].id;
  // The account's link opens its general ledger.
  await page.getByRole("link", { name: "1121 Meezan current account" }).click();
  await expect(page).toHaveURL(new RegExp(`/reports/general-ledger\\?account=${bankId}$`));
  await expect(page.getByRole("heading", { name: /General ledger/ })).toBeVisible();

  await payByCheque(page, "000123", "25000");
  await expect(page.getByRole("heading", { name: "PV-2627-00001" })).toBeVisible();
  await expect(visible(page, "cheque-status")).toHaveText("Issued");
  expect(await journal({ number: "PV-2627-00001" })).toEqual(["1210 25000 0", "2160 0 25000"]);

  // The register, under Purchases: waiting for the bank.
  await page.goto("/purchases/cheques");
  await expect(visible(page, "cheques-waiting")).toContainText("25,000.00");
  const register = page.getByRole("table", { name: "Cheques issued" });
  await expect(register.locator("tbody tr")).toHaveCount(1);
  await expect(register.locator("tbody tr").first()).toContainText("000123");
  await expect(register.locator("tbody tr").first()).toContainText("Sialkot Gear");
  await expect(register.locator("tbody tr").first()).toContainText("due now");
  // Marked cleared, today.
  await register.getByRole("button", { name: "Mark cleared" }).click();
  await expect(page.getByText("No cheque matches.")).toBeVisible();
  await page.getByLabel("Status").selectOption("cleared");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(register.locator("tbody tr").first()).toContainText("Cleared");
  expect(await journal({ source: "supplier_cheque_clearance" })).toEqual(["2160 25000 0", "1121 0 25000"]);
  // That bank reconciliation offers this line, with the cheque's number, is tested against the
  // database in src/modules/supplier-payments/supplier-side.test.ts (the screen lists lines once a
  // statement is imported, as e2e/bank-reconciliation.spec.ts does).
});

test("a cheque stopped before the bank pays it cancels the payment", async ({ page }) => {
  await signIn(page, owner);
  await payByCheque(page, "000124", "8000");
  await expect(page.getByRole("heading", { name: "PV-2627-00002" })).toBeVisible();
  await page.goto("/purchases/cheques");
  const register = page.getByRole("table", { name: "Cheques issued" });
  await register.getByText("Stop this cheque").click();
  await register.getByLabel("Reason, cheque 000124").fill("Supplier lost it");
  await register.getByRole("button", { name: "Stop cheque" }).click();
  await expect(page.getByText("No cheque matches.")).toBeVisible();
  await page.getByLabel("Status").selectOption("stopped");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(register.locator("tbody tr").first()).toContainText("Supplier lost it");
  await register.getByRole("link", { name: "PV-2627-00002" }).click();
  await expect(visible(page, "document-status")).toHaveText("Cancelled");
  await expect(visible(page, "cheque-status")).toHaveText("Cancelled (stopped)");
  const [{ held }] = await sql<{ held: string }[]>`
    select coalesce(sum(l.credit - l.debit), 0)::numeric(20,2)::text as held from public.journal_lines l join public.accounts a on a.id = l.account_id
    where l.tenant_id = ${tenantId} and a.control_type = 'cheques_issued'`;
  expect(held).toBe("0.00");
});
