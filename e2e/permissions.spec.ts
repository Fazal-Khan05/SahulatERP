import { expect } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, emailFor, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, railLabels, signIn, test } from "./support/ui";

// One person's own permissions on screen: the owner takes areas away from an accountant, whose
// open page loses them at the next click; the owner lets a sales manager invite people, who can
// then invite someone, but never with more than their own. Every refusal is tested against the
// database in src/modules/tenant/access.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let clerk: TestUser;
let manager: TestUser;
let tenantId: string;

test.beforeAll(async () => {
  sql = adminSql();
  [owner, clerk, manager] = [
    await createUser("permissions-owner", { canCreateCompany: true }),
    await createUser("permissions-clerk", { canCreateCompany: false }),
    await createUser("permissions-manager", { canCreateCompany: false }),
  ];
});

test.afterAll(async () => {
  await sql.end();
});

test("the owner limits an accountant, from their next click", async ({ browser, page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Permissions Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  for (const [user, role] of [[clerk, "accountant"], [manager, "sales_manager"]] as const) {
    await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${user.id}, ${user.email}, ${role}, ${owner.id})`;
  }

  const theirs = await browser.newContext();
  const clerkPage = await theirs.newPage();
  await signIn(clerkPage, clerk);
  await clerkPage.goto("/suppliers");
  await expect(clerkPage.getByRole("link", { name: "New supplier" })).toBeVisible();
  expect(await railLabels(clerkPage)).toEqual(expect.arrayContaining(["Suppliers", "Journals"]));

  await page.goto("/settings/members");
  await expect(page.getByTestId(`member-${owner.email}`).getByRole("link", { name: "Permissions" })).toHaveCount(0);
  await page.getByTestId(`member-${clerk.email}`).getByRole("link", { name: "Permissions" }).click();
  await expect(page.getByRole("heading", { name: `Permissions of ${clerk.email}` })).toBeVisible();
  // Settings is not part of an accountant's role, so there is nothing to choose there.
  await expect(page.getByRole("combobox", { name: "Settings" })).toHaveCount(0);
  await page.getByLabel("Customers", { exact: true }).selectOption({ label: "No access" });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("form-error")).toContainText("Sales needs Customers.");
  await page.getByLabel("Customers", { exact: true }).selectOption({ label: "View and edit" });
  await page.getByLabel("Purchases and suppliers").selectOption({ label: "View only" });
  await page.getByLabel("Accounts and reports").selectOption({ label: "No access" });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved. It applies from the person's next click.");
  await expect(page.getByLabel("Purchases and suppliers")).toHaveValue("view");
  await page.goto("/settings/members");
  await expect(page.getByTestId(`member-${clerk.email}`).getByTestId("member-role")).toContainText("Purchases and suppliers: view only, Accounts and reports: no access");

  // The accountant's next click: suppliers to look at, no journals, and neither by its address.
  await clerkPage.goto("/suppliers");
  await expect(clerkPage.getByRole("heading", { name: "Suppliers" })).toBeVisible();
  await expect(clerkPage.getByRole("link", { name: "New supplier" })).toHaveCount(0);
  const rail = await railLabels(clerkPage);
  expect(rail).toContain("Suppliers");
  expect(rail).not.toContain("Journals");
  await clerkPage.goto("/journals");
  await expect(clerkPage.getByRole("table")).toHaveCount(0);
  await expect(clerkPage.getByRole("link", { name: "New journal" })).toHaveCount(0);
  await clerkPage.goto("/settings/members");
  await expect(clerkPage.getByText("Only an owner or an auditor can see the members.")).toBeVisible();
  await clerkPage.goto(`/settings/members/${clerk.id}`);
  await expect(clerkPage.getByText("Only an owner can change what a person may see and do.")).toBeVisible();
  await theirs.close();

  await page.goto("/settings/activity");
  await expect(page.getByRole("table", { name: "Activity" }).getByText("Changed what a member may see and do")).toBeVisible();
  await page.goto(`/settings/members/${owner.id}`);
  await expect(page.getByText("An owner can always do everything.")).toBeVisible();
});

test("a manager the owner allows invites someone, with no more than their own access", async ({ browser, page }) => {
  await signIn(page, owner);
  await page.goto(`/settings/members/${manager.id}`);
  await page.getByLabel("Items and price lists").selectOption({ label: "View only" });
  await page.getByLabel("May invite people").check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved. It applies from the person's next click.");

  const theirs = await browser.newContext();
  const managerPage = await theirs.newPage();
  await signIn(managerPage, manager);
  await managerPage.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Invite people" }).click();
  await expect(managerPage.getByRole("heading", { name: "Invite someone" })).toBeVisible();
  await expect(managerPage.getByRole("table", { name: "Members" })).toHaveCount(0);
  await expect(managerPage.getByLabel("Role").locator("option:not([disabled])")).toHaveText(["Sales Manager", "Salesperson"]);

  const email = emailFor("permissions-invited");
  await managerPage.getByLabel("Email").fill(email);
  await managerPage.getByLabel("Role").selectOption({ label: "Sales Manager" });
  await managerPage.getByText("Permissions", { exact: true }).click();
  await expect(managerPage.getByLabel("Items and price lists").locator("option")).toHaveText(["View only", "No access"]);
  await managerPage.getByLabel("Money received").selectOption({ label: "No access" });
  await managerPage.getByRole("button", { name: "Invite" }).click();
  await expect(managerPage.getByRole("status")).toContainText("Invitation recorded.");
  await expect(managerPage.getByRole("list", { name: "Pending invitations" })).toContainText(email);
  const [row] = await sql<{ role: string; area_limits: unknown; created_by: string }[]>`select role::text, area_limits, created_by from public.invitations where tenant_id = ${tenantId} and email = ${email}`;
  expect(row).toEqual({ role: "sales_manager", area_limits: { items: "view", receipts: "none" }, created_by: manager.id });

  // The owner takes the tick away: the menu entry goes, and the invitation nobody has acted on with it.
  await page.getByLabel("May invite people").uncheck();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await sql<{ may_invite: boolean }[]>`select may_invite from public.memberships where tenant_id = ${tenantId} and user_id = ${manager.id}`)[0].may_invite).toBe(false);
  await expect(page.getByLabel("May invite people")).not.toBeChecked();
  await managerPage.goto("/");
  expect(await railLabels(managerPage)).not.toContain("Invite people");
  await managerPage.goto("/settings/members");
  await expect(managerPage.getByText("Only an owner or an auditor can see the members.")).toBeVisible();
  await expect.poll(async () => (await sql<{ status: string }[]>`select status::text from public.invitations where tenant_id = ${tenantId} and email = ${email}`)[0].status).toBe("cancelled");
  await theirs.close();
});
