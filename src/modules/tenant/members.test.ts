import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { changeMember, createBranch, setMemberActive } from "./commands";
import { listMembers, loadWorkspace } from "./queries";
import type { TenantContext } from "./rules";

// The owner's changes to members against a real database, through the app's own path
// (app_runtime, withTenant, row-level security): a new role and branches, deactivating and
// letting back in, each with its audit row, and every refusal: anyone but an owner, an owner
// changing themselves, a branch of another company, a member of another company. A deactivated
// member's next transaction sees nothing of the company. Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-members-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const ctx = (role: TenantContext["role"], tenantId = tenantA, branchIds: string[] | null = null): TenantContext => {
  const userId = randomUUID();
  return { userId, email: `${role}-${userId.slice(0, 4)}@members.test`, tenantId, tenantName: "x", role, branchIds };
};
const owner = ctx("owner");
const secondOwner = ctx("owner");
const accountant = ctx("accountant");
const auditor = ctx("auditor");
const keeper = ctx("warehouse_manager");
const ownerB = ctx("owner", tenantB);
const memberB = ctx("salesperson", tenantB);

let admin: AdminSql;
let karachi: string;
let lahore: string;
let branchB: string;

async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const membership = async (who: TenantContext) =>
  (await admin<{ role: string; branch_ids: string[] | null; active: boolean }[]>`select role::text, branch_ids, active from public.memberships where tenant_id = ${who.tenantId} and user_id = ${who.userId}`)[0];
const auditOf = (who: TenantContext) =>
  admin<{ action: string; actor: string; before: unknown; after: unknown }[]>`
    select action, actor_user_id::text as actor, before, after from public.audit_log where tenant_id = ${tenantA} and entity = 'member' and entity_id = ${who.userId} order by at, id`;

describe.skipIf(!hasDb)("members: the owner changes roles and branches, and deactivates", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${owner.userId}), (${tenantB}, ${PREFIX + " B"}, ${ownerB.userId})`;
    await admin`insert into public.memberships ${admin(
      [owner, secondOwner, accountant, auditor, keeper, ownerB, memberB].map((who) => ({ tenant_id: who.tenantId, user_id: who.userId, email: who.email, role: who.role, branch_ids: null, created_by: owner.userId })),
    )}`;
    karachi = (await createBranch(owner, "Karachi")).id;
    lahore = (await createBranch(owner, "Lahore")).id;
    branchB = (await createBranch(ownerB, "Quetta")).id;
  }, 120_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("changes a member's role and branches, with the audit row before and after", async () => {
    await changeMember(owner, { userId: accountant.userId, role: "sales_manager", branchIds: [lahore, karachi, lahore] });
    const changed = await membership(accountant);
    expect(changed.role).toBe("sales_manager");
    expect([...changed.branch_ids!].sort()).toEqual([karachi, lahore].sort());
    const [row] = await auditOf(accountant);
    expect(row).toMatchObject({ action: "member.change", actor: owner.userId, before: { email: accountant.email, role: "accountant", branchIds: null }, after: { email: accountant.email, role: "sales_manager" } });
    // Changing nothing writes nothing.
    await changeMember(owner, { userId: accountant.userId, role: "sales_manager", branchIds: [karachi, lahore] });
    expect(await auditOf(accountant)).toHaveLength(1);
    // Back to every branch, as an accountant.
    await changeMember(owner, { userId: accountant.userId, role: "accountant", branchIds: null });
    expect(await membership(accountant)).toEqual({ role: "accountant", branch_ids: null, active: true });
    expect((await listMembers(owner)).find((m) => m.userId === accountant.userId)).toMatchObject({ role: "accountant", branchIds: null, active: true });
  });

  it("refuses anyone but an owner, an owner changing themselves, and branches or members of another company", async () => {
    for (const who of [accountant, auditor, keeper]) {
      await expect(changeMember(who, { userId: keeper.userId, role: "salesperson", branchIds: null })).rejects.toThrow("Only an owner can change members.");
      await expect(setMemberActive(who, keeper.userId, false)).rejects.toThrow("Only an owner can change members.");
      // Past the app, the database says the same.
      expect(await codeOf(who, sql`select app.change_member(${keeper.userId}::uuid, 'salesperson', null)`)).toBe("42501");
      expect(await codeOf(who, sql`select app.set_member_active(${keeper.userId}::uuid, false)`)).toBe("42501");
      expect(await codeOf(who, sql`update public.memberships set role = 'owner' where user_id = ${who.userId}`)).toBe("42501");
    }
    await expect(changeMember(owner, { userId: owner.userId, role: "accountant", branchIds: null })).rejects.toThrow("You cannot change your own role");
    await expect(setMemberActive(owner, owner.userId, false)).rejects.toThrow("You cannot deactivate yourself");
    // What a tampered button sends back is not taken for yes or no.
    await expect(setMemberActive(owner, keeper.userId, "yes" as unknown as boolean)).rejects.toThrow("Choose whether the member is active.");
    expect(await codeOf(owner, sql`select app.change_member(${owner.userId}::uuid, 'accountant', null)`)).toBe("SE082");
    expect(await codeOf(owner, sql`select app.set_member_active(${owner.userId}::uuid, false)`)).toBe("SE082");
    // An owner works in every branch; branches are this company's, at least one.
    await expect(changeMember(owner, { userId: keeper.userId, role: "owner", branchIds: [karachi] })).rejects.toThrow("An owner always has every branch.");
    expect(await codeOf(owner, sql`select app.change_member(${keeper.userId}::uuid, 'owner', ${`{${karachi}}`}::uuid[])`)).toBe("SE084");
    await expect(changeMember(owner, { userId: keeper.userId, role: "warehouse_manager", branchIds: [branchB] })).rejects.toThrow("Choose a role, and branches of this company");
    expect(await codeOf(owner, sql`select app.change_member(${keeper.userId}::uuid, 'warehouse_manager', '{}'::uuid[])`)).toBe("SE084");
    // A member of another company is no member here.
    await expect(setMemberActive(owner, memberB.userId, false)).rejects.toThrow("not a member of this company");
    await expect(changeMember(owner, { userId: memberB.userId, role: "auditor", branchIds: null })).rejects.toThrow("not a member of this company");
    expect(await membership(memberB)).toEqual({ role: "salesperson", branch_ids: null, active: true });
    // Nothing above was written, and the app's role cannot write a look-alike audit row.
    expect(await auditOf(keeper)).toEqual([]);
    expect(await codeOf(owner, sql`insert into public.audit_log (tenant_id, actor_user_id, actor_role, action, entity) values (${tenantA}, ${owner.userId}, 'owner', 'member.deactivate', 'member')`)).toBe("42501");
  });

  it("deactivates a member, whose next transaction sees nothing of the company, and lets them back in", async () => {
    // Before: the warehouse sees the company and its branches.
    expect((await loadWorkspace(keeper.userId, tenantA)).active?.tenantId).toBe(tenantA);
    expect(await withTenant(keeper.userId, tenantA, (tx) => tx.execute(sql`select app.tenant_id() as t`))).toEqual([{ t: tenantA }]);

    await setMemberActive(owner, keeper.userId, false);
    expect(await membership(keeper)).toEqual({ role: "warehouse_manager", branch_ids: null, active: false });
    // The very next request: no company to enter, nothing to read, nothing to write, whatever the browser still holds.
    const workspace = await loadWorkspace(keeper.userId, tenantA);
    expect(workspace.active).toBeNull();
    expect(workspace.memberships).toEqual([]);
    expect(await withTenant(keeper.userId, tenantA, (tx) => tx.execute(sql`select app.tenant_id() as t, app.tenant_role() as r, (select count(*)::int from public.branches) as b`))).toEqual([{ t: null, r: null, b: 0 }]);
    await expect(createBranch({ ...keeper, role: "owner" }, "Sukkur")).rejects.toThrow();
    // History stays: the member is still listed, as deactivated, and so is what they did.
    expect((await listMembers(owner)).find((m) => m.userId === keeper.userId)).toMatchObject({ active: false });
    // Asking again writes nothing.
    await setMemberActive(owner, keeper.userId, false);
    expect((await auditOf(keeper)).map((a) => a.action)).toEqual(["member.deactivate"]);

    await setMemberActive(owner, keeper.userId, true);
    expect((await loadWorkspace(keeper.userId, tenantA)).active?.tenantId).toBe(tenantA);
    const rows = await auditOf(keeper);
    expect(rows.map((a) => a.action)).toEqual(["member.deactivate", "member.reactivate"]);
    expect(rows[0]).toMatchObject({ before: { active: true }, after: { active: false } });
  });

  it("lets one owner demote or deactivate another, and a demoted owner can change nobody", async () => {
    await changeMember(owner, { userId: secondOwner.userId, role: "accountant", branchIds: [karachi] });
    expect(await membership(secondOwner)).toMatchObject({ role: "accountant", active: true });
    // The second owner's open screen still says owner; the database no longer agrees.
    await expect(changeMember(secondOwner, { userId: owner.userId, role: "accountant", branchIds: null })).rejects.toThrow("Only an owner can change members.");
    expect(await codeOf(secondOwner, sql`select app.change_member(${owner.userId}::uuid, 'accountant', null)`)).toBe("42501");
    // Made an owner again, then deactivated: the first owner stays the one active owner.
    await changeMember(owner, { userId: secondOwner.userId, role: "owner", branchIds: null });
    await setMemberActive(owner, secondOwner.userId, false);
    const owners = await admin`select count(*)::int as n from public.memberships where tenant_id = ${tenantA} and role = 'owner' and active`;
    expect(owners[0].n).toBe(1);
    expect(await membership(owner)).toEqual({ role: "owner", branch_ids: null, active: true });
  });
});
