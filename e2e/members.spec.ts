import { expect } from "@playwright/test";
import { adminSql, type AdminSql } from "../tests/support/admin-db";
import { createUser, hasE2EEnv, type TestUser } from "./support/admin";
import { createCompany, signIn, test } from "./support/ui";

// Batch E on screen: the owner changes a member's role and branches under Settings, Members,
// then deactivates them. The member's page, open all the while, stops working at their next
// click; their history stays. Every refusal is tested against the database in
// src/modules/tenant/members.test.ts.

test.describe.configure({ mode: "serial" });
test.skip(!hasE2EEnv(), "needs the Supabase and database settings in .env.local");

let sql: AdminSql;
let owner: TestUser;
let clerk: TestUser;
let tenantId: string;

test.beforeAll(async () => {
  sql = adminSql();
  owner = await createUser("members-owner", { canCreateCompany: true });
  clerk = await createUser("members-clerk", { canCreateCompany: false });
});

test.afterAll(async () => {
  await sql.end();
});

test("the owner changes a member's role and branches, then deactivates them", async ({ browser, page }) => {
  await signIn(page, owner);
  await createCompany(page, "E2E Members Traders");
  tenantId = (await sql<{ id: string }[]>`select id from public.tenants where created_by = ${owner.id}`)[0].id;
  await sql`insert into public.branches (tenant_id, name, created_by) values (${tenantId}, 'Lahore', ${owner.id})`;
  await sql`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantId}, ${clerk.id}, ${clerk.email}, 'accountant', ${owner.id})`;

  // The member is signed in and working, in a browser of their own.
  const theirs = await browser.newContext();
  const clerkPage = await theirs.newPage();
  await signIn(clerkPage, clerk);
  await clerkPage.goto("/journals");
  await expect(clerkPage).toHaveURL(/\/journals$/);

  await page.goto("/settings/members");
  const row = page.getByTestId(`member-${clerk.email}`);
  await expect(row.getByTestId("member-role")).toHaveText("Accountant");
  await expect(row.getByTestId("member-branches")).toHaveText("Every branch");
  // The owner's own row offers nothing to change.
  await expect(page.getByTestId(`member-${owner.email}`)).toContainText("You. Another owner can change you.");

  await row.getByText("Role and branches").click();
  await row.getByLabel("Role").selectOption({ label: "Auditor" });
  await row.getByLabel("Only these").check();
  await row.getByLabel("Lahore").check();
  await row.getByRole("button", { name: "Save" }).click();
  await expect(row.getByRole("status")).toHaveText("Saved. It applies from the member's next click.");
  await expect(row.getByTestId("member-role")).toHaveText("Auditor");
  await expect(row.getByTestId("member-branches")).toHaveText("Lahore");
  const [changed] = await sql<{ role: string; branches: number }[]>`select role::text, cardinality(branch_ids) as branches from public.memberships where tenant_id = ${tenantId} and user_id = ${clerk.id}`;
  expect(changed).toEqual({ role: "auditor", branches: 1 });

  await row.getByRole("button", { name: "Deactivate" }).click();
  await expect(row.getByTestId("member-status")).toHaveText("Deactivated");
  await expect(row.getByRole("button", { name: "Let back in" })).toBeVisible();

  // The member's next click finds no company; nothing of it shows.
  await clerkPage.goto("/journals");
  await expect(clerkPage.getByRole("heading", { name: "No company yet" })).toBeVisible();
  await theirs.close();

  // Each change is in the activity log, with before and after.
  const logged = await sql<{ action: string }[]>`select action from public.audit_log where tenant_id = ${tenantId} and entity = 'member' order by at`;
  expect(logged.map((r) => r.action)).toEqual(["member.change", "member.deactivate"]);
  await page.goto("/settings/activity");
  await expect(page.getByRole("table", { name: "Activity" }).getByText("Deactivated a member")).toBeVisible();

  // Let back in: listed as active again.
  await page.goto("/settings/members");
  await page.getByTestId(`member-${clerk.email}`).getByRole("button", { name: "Let back in" }).click();
  await expect(page.getByTestId(`member-${clerk.email}`).getByTestId("member-status")).toHaveText("Active");
});
