import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { identityProof } from "@/db/identity-proof";
import { enterAs, enterSql } from "../../../tests/support/identity";
import { addAccount, deleteAccount, seedAccounts, setAccountArchived, updateAccount } from "./commands";
import { getAccount, hasAccounts, listAccounts } from "./queries";
import { CONTROL_TYPES } from "./rules";
import { accounts } from "./schema";

// The chart of accounts against a real database, through the app's own path (app_runtime,
// withTenant, row-level security). Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-accounts-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const tenantC = randomUUID();
const roles = ["owner", "accountant", "auditor", "salesperson"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const ownerB = randomUUID();
const ctx = (userId: string, tenantId: string, role: TenantContext["role"]): TenantContext => ({ userId, email: `${role}@accounts.test`, tenantId, tenantName: "x", role, branchIds: null });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<(typeof roles)[number], TenantContext>;
const otherOwner = ctx(ownerB, tenantB, "owner");
const DENIED = "42501";
const CHECK = "23514";

let admin: AdminSql;

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const byCode = async (code: string) => {
  const found = (await listAccounts(as.owner)).find((account) => account.code === code);
  if (!found) throw new Error(`no account ${code}`);
  return found;
};

describe.skipIf(!hasDb)("the chart of accounts", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, created_by: userIds.owner })),
      { tenant_id: tenantB, user_id: ownerB, email: otherOwner.email, role: "owner", created_by: ownerB },
    ])}`;
  });

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB, tenantC]);
    await admin.end();
    await closeDb();
  });

  it("gives a company its starting chart once, by the owner", async () => {
    expect(await hasAccounts(as.owner)).toBe(false);
    await expect(seedAccounts(as.accountant, "trading")).rejects.toThrow("Only the owner can create the chart of accounts.");
    await expect(seedAccounts(as.owner, "manufacturing")).rejects.toThrow("Choose a chart of accounts to start from.");
    // Two clicks at the same moment make one chart, not two. The standard chart's 66 accounts,
    // Purchase price differences, which Step 25 adds with a function of its own, Employer EOBI and
    // social security, which Step 41 adds with one of its own, Loans and advances to staff,
    // which Step 42 adds with another, Bad debts, which batch D adds, Stock moving between branches, which batch E adds, Cheques issued, not yet presented, which Batch C adds, and Gain or loss on disposal of fixed assets, which batch G adds.
    const twice = await Promise.all([seedAccounts(as.owner, "trading"), seedAccounts(as.owner, "trading")]);
    expect(twice.map((r) => r.created).sort((a, b) => a - b)).toEqual([0, 73]);
    expect((await seedAccounts(as.owner, "trading")).created).toBe(0);

    const chart = await listAccounts(as.auditor);
    expect(chart).toHaveLength(73);
    expect(chart.filter((a) => a.depth === 0).map((a) => `${a.code} ${a.name} ${a.type}`)).toEqual(["1000 Assets asset", "2000 Liabilities liability", "3000 Equity equity", "4000 Income income", "5000 Expenses expense"]);
    // Every account a posting must find is there once, locked; headings are locked too.
    const locked = chart.filter((a) => a.isControl && a.controlType !== null);
    expect(locked.map((a) => a.controlType).sort()).toEqual(Object.keys(CONTROL_TYPES).sort());
    expect(chart.filter((a) => a.isGroup).every((a) => a.isControl)).toBe(true);
    // A child is always the type of its parent, and a parent is always a heading.
    const byId = new Map(chart.map((a) => [a.id, a]));
    for (const account of chart.filter((a) => a.parentId)) {
      const parent = byId.get(account.parentId!)!;
      expect([parent.type, parent.isGroup], account.code).toEqual([account.type, true]);
    }
    expect(chart.find((a) => a.code === "1111")).toMatchObject({ name: "Cash in hand", controlType: "cash", isControl: false });
    const [audited] = await admin`select actor_role, after from public.audit_log where tenant_id = ${tenantA} and action = 'accounts.seed'`;
    expect(audited).toEqual({ actor_role: "owner", after: { template: "trading", accounts: 73 } });
    // The other company has none, and sees none of these.
    expect(await hasAccounts(otherOwner)).toBe(false);
    expect(await withTenant(ownerB, tenantA, (tx) => tx.select().from(accounts))).toEqual([]);
  });

  it("adds a sub-account under Expenses, and a bank account under Bank accounts", async () => {
    const expenses = await byCode("5000");
    const added = await addAccount(as.accountant, { parentId: expenses.id, name: " Packing   material ", code: "", kind: "account" });
    expect(added.code).toBe("5900");
    expect(await getAccount(as.auditor, added.id)).toMatchObject({ name: "Packing material", type: "expense", parentId: expenses.id, isGroup: false, isControl: false, controlType: null });
    const bank = await addAccount(as.owner, { parentId: (await byCode("1120")).id, name: "HBL current account", code: "", kind: "account" });
    expect(bank.code).toBe("1121");
    expect(await getAccount(as.owner, bank.id)).toMatchObject({ type: "asset", controlType: "bank" });
    // A heading of the company's own, and an account beneath it with a typed code.
    const heading = await addAccount(as.owner, { parentId: expenses.id, name: "Branch costs", code: "5950", kind: "heading" });
    const under = await addAccount(as.owner, { parentId: heading.id, name: "Lahore branch rent", code: "br-1", kind: "account" });
    expect(under.code).toBe("BR-1");

    await expect(addAccount(as.owner, { parentId: added.id, name: "Under an account", kind: "account" })).rejects.toThrow("Packing material is an account, not a heading. Choose a heading.");
    await expect(addAccount(as.owner, { parentId: expenses.id, name: "packing MATERIAL", kind: "account" })).rejects.toThrow("Another account already has this name.");
    await expect(addAccount(as.owner, { parentId: expenses.id, name: "Something else", code: "5900", kind: "account" })).rejects.toThrow("Another account already has this code.");
    await expect(addAccount(as.owner, { parentId: randomUUID(), name: "Nowhere", kind: "account" })).rejects.toThrow("Choose the heading the account sits under.");
    for (const role of ["auditor", "salesperson"] as const) {
      await expect(addAccount(as[role], { parentId: expenses.id, name: "Not allowed", kind: "account" }), role).rejects.toThrow("Only an owner or an accountant can change the chart of accounts.");
    }
    await expect(listAccounts(as.salesperson)).rejects.toThrow("Only an owner, an accountant or an auditor can see the chart of accounts.");
    const [audited] = await admin`select actor_role, after from public.audit_log where tenant_id = ${tenantA} and action = 'account.create' and entity_id = ${added.id}`;
    expect(audited).toEqual({ actor_role: "accountant", after: { code: "5900", name: "Packing material", under: "5000", type: "expense", heading: false } });
  });

  it("renames the company's own accounts and leaves the locked ones alone", async () => {
    const packing = await byCode("5900");
    await updateAccount(as.accountant, packing.id, { name: "Packing and wrapping", code: "5910" }, packing.updatedAt.toISOString());
    expect(await getAccount(as.owner, packing.id)).toMatchObject({ name: "Packing and wrapping", code: "5910" });
    // A form opened before that change cannot overwrite it.
    await expect(updateAccount(as.owner, packing.id, { name: "Stale", code: "5910" }, packing.updatedAt.toISOString())).rejects.toThrow("Someone changed this account after you opened it.");
    await expect(updateAccount(as.owner, packing.id, { name: "Rent", code: "5910" })).rejects.toThrow("Another account already has this name.");
    await expect(updateAccount(as.owner, packing.id, { name: "Packing and wrapping", code: "5230" })).rejects.toThrow("Another account already has this code.");
    const receivables = await byCode("1200");
    await expect(updateAccount(as.owner, receivables.id, { name: "Debtors", code: "1200" })).rejects.toThrow("locked");
    await expect(setAccountArchived(as.owner, receivables.id, true)).rejects.toThrow("locked");
    await expect(deleteAccount(as.owner, receivables.id)).rejects.toThrow("locked");
    await expect(updateAccount(as.auditor, packing.id, { name: "No", code: "5910" })).rejects.toThrow("Only an owner or an accountant");
    const [audited] = await admin`select before, after from public.audit_log where tenant_id = ${tenantA} and action = 'account.update'`;
    expect(audited).toEqual({ before: { code: "5900", name: "Packing material" }, after: { code: "5910", name: "Packing and wrapping" } });
  });

  it("archives, restores and deletes", async () => {
    const heading = await byCode("5950");
    const under = await byCode("BR-1");
    await expect(setAccountArchived(as.owner, heading.id, true)).rejects.toThrow("Archive the accounts under this heading first.");
    await expect(deleteAccount(as.owner, heading.id)).rejects.toThrow("This heading has accounts under it, so it cannot be deleted.");
    await setAccountArchived(as.accountant, under.id, true);
    await setAccountArchived(as.accountant, heading.id, true);
    await expect(updateAccount(as.owner, under.id, { name: "Changed", code: "BR-1" })).rejects.toThrow("Restore the account before changing it.");
    await expect(addAccount(as.owner, { parentId: (await byCode("5000")).id, name: "lahore branch rent", kind: "account" })).rejects.toThrow("An archived account, BR-1, already has this name. Restore it instead.");
    // A form opened before the archive cannot delete what it no longer shows.
    await expect(deleteAccount(as.owner, under.id, under.updatedAt.toISOString())).rejects.toThrow("Someone changed this account after you opened it.");
    await expect(addAccount(as.owner, { parentId: heading.id, name: "Under archived", kind: "account" })).rejects.toThrow("Branch costs is archived.");
    await expect(setAccountArchived(as.owner, under.id, false)).rejects.toThrow("Restore the heading Branch costs first.");
    await setAccountArchived(as.owner, heading.id, false);
    await setAccountArchived(as.owner, under.id, false);
    expect((await getAccount(as.owner, under.id))?.archivedAt).toBeNull();

    // An account nothing uses is deleted; then its heading can go too.
    await deleteAccount(as.accountant, under.id);
    await deleteAccount(as.owner, heading.id);
    expect(await getAccount(as.owner, under.id)).toBeNull();
    await expect(deleteAccount(as.owner, under.id)).rejects.toThrow("That account is not in this company.");
    await expect(deleteAccount(as.auditor, (await byCode("5910")).id)).rejects.toThrow("Only an owner or an accountant");
    const actions = await admin`select action from public.audit_log where tenant_id = ${tenantA} and action in ('account.archive', 'account.restore', 'account.delete') order by at`;
    expect(actions.map((a) => a.action)).toEqual(["account.archive", "account.archive", "account.restore", "account.restore", "account.delete", "account.delete"]);
  });

  it("keeps the same rules in the database, whatever the app does", async () => {
    const expenses = await byCode("5000");
    const rent = await byCode("5230");
    const receivables = await byCode("1200");
    const assets = await byCode("1000");
    const mine = (id: string) => and(eq(accounts.tenantId, tenantA), eq(accounts.id, id));
    const row = { tenantId: tenantA, parentId: expenses.id, code: "5900", name: "Raw insert", type: "expense", isGroup: false, createdBy: userIds.owner };
    const insert = (who: string, values: Record<string, unknown>) => codeOf(() => withTenant(who, tenantA, (tx) => tx.insert(accounts).values({ ...row, ...values } as typeof accounts.$inferInsert)));

    // Who may write, and under whose name.
    expect(await insert(userIds.auditor, { createdBy: userIds.auditor })).toBe(DENIED);
    expect(await insert(userIds.salesperson, { createdBy: userIds.salesperson })).toBe(DENIED);
    expect(await insert(userIds.owner, { createdBy: userIds.accountant })).toBe(DENIED);
    // Nobody can add a locked account or a root, or move into another company.
    expect(await insert(userIds.owner, { isControl: true, controlType: "made_up" })).toBe(DENIED);
    expect(await insert(userIds.owner, { parentId: null })).toBe(CHECK);
    expect(await insert(userIds.owner, { tenantId: tenantB })).toBe(DENIED);
    // An account sits under a heading of its own type, and takes what it is for from it.
    expect(await insert(userIds.owner, { parentId: rent.id })).toBe("SE031");
    expect(await insert(userIds.owner, { parentId: assets.id })).toBe("23503");
    expect(await insert(userIds.owner, { controlType: "bank" })).toBe("SE033");
    expect(await insert(userIds.owner, { parentId: (await byCode("1120")).id, type: "asset" })).toBe("SE033");
    expect(await insert(userIds.owner, { code: "59 00" })).toBe(CHECK);
    expect(await insert(userIds.owner, { type: "other" })).toBe(CHECK);
    // At most five levels below a root, and a heading at most four.
    let parent = expenses.id;
    for (let level = 1; level <= 4; level += 1) parent = (await addAccount(as.owner, { parentId: parent, name: `Level ${level}`, code: `L${level}`, kind: "heading" })).id;
    await expect(addAccount(as.owner, { parentId: parent, name: "Level 5 heading", code: "L5H", kind: "heading" })).rejects.toThrow("A heading cannot sit at the deepest level");
    expect(await insert(userIds.owner, { parentId: parent, isGroup: true, code: "L5H" })).toBe("SE034");
    await addAccount(as.owner, { parentId: parent, name: "Level 5", code: "L5", kind: "account" });

    // A heading with live accounts under it is not archived, an account is not restored under an
    // archived heading, an archived account is not renamed, and the times are the database's own.
    const l3 = await byCode("L3");
    const l4 = await byCode("L4");
    const l5 = await byCode("L5");
    const set = (id: string, change: Record<string, unknown>) => codeOf(() => withTenant(userIds.accountant, tenantA, (tx) => tx.update(accounts).set(change).where(mine(id))));
    const archive = { archivedAt: new Date("1990-01-01T00:00:00Z"), archivedBy: userIds.accountant };
    expect(await set(l4.id, archive)).toBe("SE036");
    expect(await set(l5.id, { ...archive, updatedAt: new Date("1990-01-01T00:00:00Z") })).toBeUndefined();
    const [stamped] = await admin`select archived_at > now() - interval '1 hour' as archived_now, updated_at > now() - interval '1 hour' as updated_now from public.accounts where id = ${l5.id}`;
    expect(stamped).toEqual({ archived_now: true, updated_now: true });
    expect(await set(l5.id, { name: "Renamed while archived" })).toBe("SE035");
    expect(await set(l4.id, archive)).toBeUndefined();
    expect(await set(l5.id, { archivedAt: null, archivedBy: null })).toBe("SE032");
    expect(await set(l4.id, { archivedAt: null, archivedBy: null })).toBeUndefined();
    expect(l3.archivedAt).toBeNull();
    // The rules for where an account sits are read only inside the caller's own company.
    const theirs = (await admin`select id from public.accounts where tenant_id = ${tenantB} and code = '5230'`)[0]?.id ?? randomUUID();
    expect(await insert(userIds.owner, { tenantId: tenantB, parentId: theirs })).toBe(DENIED);

    // A locked account cannot be changed or removed by anyone; nothing can be moved or retyped.
    const touched = await withTenant(userIds.owner, tenantA, (tx) => tx.update(accounts).set({ name: "Debtors" }).where(mine(receivables.id)).returning({ id: accounts.id }));
    expect(touched).toEqual([]);
    expect(await withTenant(userIds.owner, tenantA, (tx) => tx.delete(accounts).where(mine(receivables.id)).returning({ id: accounts.id }))).toEqual([]);
    for (const change of [{ parentId: assets.id }, { type: "asset" }, { isGroup: true }, { isControl: true }, { controlType: "bank" }, { tenantId: tenantB }, { createdBy: userIds.accountant }]) {
      expect(await codeOf(() => withTenant(userIds.owner, tenantA, (tx) => tx.update(accounts).set(change).where(mine(rent.id)))), JSON.stringify(change)).toBe(DENIED);
    }
    // An auditor or a salesperson changes and deletes nothing; archiving is under one's own name.
    expect(await withTenant(userIds.auditor, tenantA, (tx) => tx.update(accounts).set({ name: "No" }).where(mine(rent.id)).returning({ id: accounts.id }))).toEqual([]);
    expect(await withTenant(userIds.auditor, tenantA, (tx) => tx.delete(accounts).where(mine(rent.id)).returning({ id: accounts.id }))).toEqual([]);
    expect(await withTenant(userIds.salesperson, tenantA, (tx) => tx.select().from(accounts))).toEqual([]);
    expect(await codeOf(() => withTenant(userIds.owner, tenantA, (tx) => tx.update(accounts).set({ archivedAt: new Date(), archivedBy: userIds.accountant }).where(mine(rent.id))))).toBe(DENIED);
    // A statement cannot change which company it is in half-way, to slip a row past these rules.
    expect(
      await codeOf(() =>
        withTenant(userIds.owner, tenantA, (tx) =>
          tx.execute(sql`update public.accounts
            set name = case when code = '5240' and ${enterSql(userIds.owner, null)} = '' then name else name end, archived_at = '1990-01-01', archived_by = ${userIds.owner}
            where tenant_id = ${tenantA} and code in ('5230', '5240')`),
        ),
      ),
    ).toBe(DENIED);
    // The starting chart cannot be written into another company, or by anyone but the owner.
    expect(await codeOf(() => withTenant(userIds.accountant, tenantA, (tx) => tx.execute(`select app.seed_accounts('trading')`)))).toBe(DENIED);
    expect(await codeOf(() => withTenant(userIds.owner, tenantB, (tx) => tx.execute(`select app.seed_accounts('trading')`)))).toBe(DENIED);
    expect(await codeOf(() => withTenant(ownerB, tenantB, (tx) => tx.execute(`select app.seed_accounts('unknown')`)))).toBe(CHECK);
  });

  // drizzle/0019_journal_documents.sql: a later step adds its accounts with a function of its
  // own, and never writes the starting chart out again.
  // drizzle/0031_identity_proof.sql. Every policy asks "which company?" and "which role?" as two
  // questions, each answered once, when first needed. A salesperson here who owned a company of
  // their own could change company between the two, inside one statement, and read this chart
  // with the other company's role (found by the reviewer of Step 25; docs/later/step-25.md has
  // the statement, which is the one below). Who a transaction is now comes from a row the
  // database keeps, and one statement sees that row only as it was when the statement began.
  it("answers a policy's two questions for one company, whatever a statement does half-way", async () => {
    const seller = userIds.salesperson;
    await admin`insert into public.tenants (id, name, created_by) values (${tenantC}, ${PREFIX + " C"}, ${seller})`;
    await admin`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantC}, ${seller}, 'owner-of-c@accounts.test', 'owner', ${seller})`;
    const direct = postgres(process.env.DATABASE_URL!, { max: 1 });
    type Tx = postgres.TransactionSql;
    // The first pass of the scan asks for the company (it is part of the index condition); the
    // second row of "flip" then changes company; the role is asked when a row first reaches it.
    const read = (identify: (tx: Tx) => Promise<unknown>, change: (tx: Tx) => postgres.PendingQuery<postgres.Row[]>) =>
      direct.begin(async (tx) => {
        await identify(tx);
        const plain = (await tx`select count(*)::int as n from public.accounts`)[0].n as number;
        await tx`set local enable_seqscan = off`;
        await tx`set local enable_bitmapscan = off`;
        const [row] = await tx`
          with flip as materialized (
            select g, case when g = 2 then ${change(tx)} end as c, case when g = 1 then 'zzzz' else '' end as lo
            from generate_series(1, 2) g)
          select count(*)::int as n from flip f
          cross join lateral (select * from public.accounts x where x.code >= f.lo order by x.code offset 0) a`;
        return { plain, tricked: row.n as number };
      });
    try {
      // As the app says who it is: proven, and moved half-way with a proof that is also real,
      // because the salesperson really does own company C.
      const proof = identityProof(seller, tenantC);
      const proven = await read(
        (tx) => enterAs(tx, seller, tenantA),
        (tx) => tx`app.enter(${seller}::uuid, ${tenantC}::uuid, ${proof.expires}::bigint, ${proof.signature}::text)`,
      );
      expect(proven).toEqual({ plain: 0, tricked: 0 });
      // The same statement by someone who may read the chart reads all of it: nothing above
      // came back empty because the statement itself reads nothing.
      const ownerMove = identityProof(userIds.owner, tenantA);
      const allowed = await read(
        (tx) => enterAs(tx, userIds.owner, tenantA),
        (tx) => tx`app.enter(${userIds.owner}::uuid, ${tenantA}::uuid, ${ownerMove.expires}::bigint, ${ownerMove.signature}::text)`,
      );
      expect(allowed.plain).toBeGreaterThan(50);
      expect(allowed.tricked).toBe(allowed.plain);
      // The old way, by the two settings. With a key installed they mean nothing. Without one
      // (a development database) they are still believed, and this is the hole as it was: it
      // shows that the statement above is a real attempt and not one that would read nothing anyway.
      // A key is a shared secret or a public key (IDENTITY_SIGNING_KEY): either one ends the old way.
      const [{ keyed }] = await admin<{ keyed: boolean }[]>`select exists (select 1 from app.identity_keys) or exists (select 1 from app.identity_public_keys) as keyed`;
      const bySettings = await read(
        (tx) => tx`select set_config('app.user_id', ${seller}, true), set_config('app.tenant_id', ${tenantA}, true)`,
        (tx) => tx`set_config('app.tenant_id', ${tenantC}, true)`,
      );
      expect(bySettings.plain).toBe(0);
      if (keyed) expect(bySettings.tricked).toBe(0);
      else expect(bySettings.tricked).toBeGreaterThan(50);
    } finally {
      await direct.end();
    }
  });

  it("adds to the starting chart what a later step's own function returns", async () => {
    const tenantC = randomUUID();
    const ownerC = randomUUID();
    await admin`insert into public.tenants (id, name, created_by) values (${tenantC}, ${PREFIX + " C"}, ${ownerC})`;
    await admin`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantC}, ${ownerC}, 'owner-c@accounts.test', 'owner', ${ownerC})`;
    await admin.unsafe("drop function if exists app.chart_extra_zz_test()");
    await admin.unsafe("drop function if exists app.chart_extra_zz_wrong()");
    await admin.unsafe(`create function app.chart_extra_zz_test() returns table (code text, name text, type text, parent text, is_group boolean, is_control boolean, control_type text)
      language sql immutable as 'values (''2991'', ''Test payable'', ''liability'', ''2990'', false, true, ''zz_test''), (''2990'', ''Test heading'', ''liability'', ''2000'', true, true, null)'`);
    try {
      const { created } = await seedAccounts(ctx(ownerC, tenantC, "owner"), "trading");
      // The standard chart, Step 25's, Step 41's, Step 42's and batch D's, batch E's, Batch C's and batch G's accounts, and the two more, the heading before the account beneath it.
      expect(created).toBe(75);
      const added = await admin`
        select a.code, a.name, a.is_control, a.control_type, p.code as parent
        from public.accounts a left join public.accounts p on p.tenant_id = a.tenant_id and p.id = a.parent_id
        where a.tenant_id = ${tenantC} and a.code in ('2990', '2991') order by a.code`;
      expect(added.map((a) => ({ ...a }))).toEqual([
        { code: "2990", name: "Test heading", is_control: true, control_type: null, parent: "2000" },
        { code: "2991", name: "Test payable", is_control: true, control_type: "zz_test", parent: "2990" },
      ]);
      // An account whose parent the chart does not have is refused, not put at the top of the
      // chart; and so is a function of the right name and the wrong shape. Nothing is left behind.
      await deleteTenants(admin, [tenantC]);
      await admin`insert into public.tenants (id, name, created_by) values (${tenantC}, ${PREFIX + " C"}, ${ownerC})`;
      await admin`insert into public.memberships (tenant_id, user_id, email, role, created_by) values (${tenantC}, ${ownerC}, 'owner-c@accounts.test', 'owner', ${ownerC})`;
      const seed = () => codeOf(() => withTenant(ownerC, tenantC, (tx) => tx.execute(`select app.seed_accounts('trading')`)));
      await admin.unsafe(`create function app.chart_extra_zz_wrong() returns table (code text, name text, type text, parent text, is_group boolean, is_control boolean, control_type text)
        language sql immutable as 'values (''2995'', ''Lost'', ''liability'', ''2199'', false, false, null)'`);
      expect(await seed()).toBe(CHECK);
      await admin.unsafe("drop function app.chart_extra_zz_wrong()");
      await admin.unsafe("create function app.chart_extra_zz_wrong(p_any integer default 0) returns integer language sql immutable as 'select 1'");
      expect(await seed()).toBe(CHECK);
      expect((await admin`select 1 from public.accounts where tenant_id = ${tenantC}`).length).toBe(0);
    } finally {
      await admin.unsafe("drop function if exists app.chart_extra_zz_test()");
      await admin.unsafe("drop function if exists app.chart_extra_zz_wrong()");
      await admin.unsafe("drop function if exists app.chart_extra_zz_wrong(integer)");
      await deleteTenants(admin, [tenantC]);
    }
    // A company that already had its chart is not touched: the step gives it the account in its own migration.
    expect((await admin`select 1 from public.accounts where tenant_id = ${tenantA} and code in ('2990', '2991')`).length).toBe(0);
  });
});
