import { expect, type Locator } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { enterAs } from "../tests/support/identity";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Period close on screen (batch G): the accountant reads a month's checklist from the menu, the
// owner locks the month, the accountant closes the year once all twelve months are locked, and
// only the owner undoes the close, with a reason. What each posts and what the database refuses
// are tested in src/modules/period-close.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let accountant: TestUser;
let tenantId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("close-owner", { canCreateCompany: true });
  accountant = await createUser("close-accountant", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

const shown = (locator: Locator) => locator.filter({ visible: true });

test("the accountant checks a month, the owner locks it, and the year is closed and undone", async ({ page, browser }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Close Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${accountant.id}, ${accountant.email}, 'accountant', ${owner.id})`;
  // A year that has ended, before the one the wizard opened, with other income of 1,000 in it.
  await sql`insert into public.fiscal_periods (tenant_id, year_start, period_no, starts_on, ends_on, created_by)
    select ${tenantId}, '2025-07-01'::date, n, ('2025-07-01'::date + (n - 1) * interval '1 month')::date, ('2025-07-01'::date + n * interval '1 month' - interval '1 day')::date, ${owner.id}
    from generate_series(1, 12) n`;
  await sql.begin(async (tx) => {
    await enterAs(tx, owner.id, tenantId);
    await tx`select app.record_money_in_out(null, 'in', '2025-08-10', (select id from public.accounts where tenant_id = ${tenantId} and code = '1111'),
      (select id from public.accounts where tenant_id = ${tenantId} and code = '4200'), 1000, 'Scrap sold', null, null)`;
  });

  // The accountant reaches it from the menu, on the first month that has ended and is open.
  const context = await browser.newContext();
  const books = await context.newPage();
  await signIn(books, accountant);
  await shown(books.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Period close" }).click();
  await expect(books).toHaveURL(/\/period-close$/);
  await expect(books.getByTestId("month-status")).toContainText("July 2025");
  await expect(books.getByTestId("month-status")).toContainText("nothing waiting, ready to lock.");
  await expect(books.getByTestId("check-unbalanced:books")).toContainText("The trial balance balances");
  await expect(books.getByText("An owner locks the month once its checklist is clear.")).toBeVisible();
  await expect(books.getByRole("button", { name: /^Lock / })).toHaveCount(0);
  await expect(books.getByTestId("year-2025-07-01")).toContainText("Lock every month first: 12 still open.");

  // The owner locks July from the checklist, and the rest of the year (here, directly).
  await page.goto("/period-close?month=2025-07-01");
  await page.getByRole("button", { name: "Lock July 2025" }).click();
  await expect(page.getByTestId("month-status")).toContainText("locked.");
  await sql`update public.fiscal_periods set locked_at = now(), locked_by = ${owner.id} where tenant_id = ${tenantId} and year_start = '2025-07-01' and locked_at is null`;

  // The accountant closes the year: one journal on its last day.
  await books.reload();
  await expect(books.getByTestId("year-2025-07-01")).toContainText("12 of 12 months locked. Ready to close.");
  await books.getByRole("button", { name: "Close 2025-26" }).click();
  await expect(books.getByTestId("year-2025-07-01")).toContainText("Closed by YC-2526-00001: a profit of 1,000.00 moved to retained earnings.");
  await expect(books.getByRole("button", { name: /Undo the close/ })).toHaveCount(0);
  const lines = await sql<{ line: string }[]>`
    select a.code || ' ' || trim_scale(l.debit)::text || ' ' || trim_scale(l.credit)::text as line from public.journals j
    join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
    where j.tenant_id = ${tenantId} and j.document_number = 'YC-2526-00001' order by l.line_no`;
  expect(lines.map((r) => r.line)).toEqual(["4200 1000 0", "3300 0 1000"]);
  // The closed year's profit and loss still shows its income.
  await books.goto("/reports/profit-and-loss?from=2025-07-01&to=2026-06-30");
  await expect(books.getByRole("row", { name: /Net profit/ })).toContainText("1,000.00");
  await context.close();

  // Only the owner undoes it, with a reason; the year can then be closed again.
  await page.reload();
  await page.getByLabel("Why it is undone").fill("Closed too early");
  await page.getByRole("button", { name: "Undo the close of 2025-26" }).click();
  await expect(page.getByTestId("year-2025-07-01")).toContainText("Ready to close.");
  await expect(page.getByText("Undone before: YC-2526-00001 (Closed too early)")).toBeVisible();
  const audited = await sql<{ action: string }[]>`select action from public.audit_log where tenant_id = ${tenantId} and action like 'year_close.%' order by at`;
  expect(audited.map((a) => a.action)).toEqual(["year_close.post", "year_close.undo"]);
});
