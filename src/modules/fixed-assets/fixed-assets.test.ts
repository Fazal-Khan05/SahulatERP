import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { addCashBankAccount } from "@/modules/cash-bank/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { listAccounts } from "@/modules/ledger/queries";
import type { AccountNode } from "@/modules/ledger/rules";
import { recordMoneyInOut } from "@/modules/money-in-out/commands";
import { openFiscalYear, setPeriodLocked } from "@/modules/numbering/commands";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { postBacked, reverseBacked } from "../../../tests/support/journal";
import { addCategory, addUsualCategories, cancelRun, disposeAsset, registerAsset, removeAsset, runDepreciation } from "./commands";
import { getAsset, getRegister, listCategories, listRunnableMonths, listRuns, listUnregistered } from "./queries";

// Fixed assets against a real database, through the app's own path (app_runtime, withTenant,
// row-level security): categories, putting purchases on the register, the monthly depreciation
// journal with its catch-up and its cap, cancelling a run, selling and writing off with the gain
// or loss, taking an asset off the register, the register report against the books, and what the
// database refuses: roles, another company, a locked month, a month run twice or out of order.
// Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-fixed-assets-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "salesperson"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const ownerB = randomUUID();
const city = randomUUID();
const scopedId = randomUUID();
const ctx = (userId: string, role: TenantContext["role"], tenantId = tenantA, branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@assets.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], role)])) as Record<(typeof roles)[number], TenantContext>;
const asB = ctx(ownerB, "owner", tenantB);
const scoped = ctx(scopedId, "accountant", tenantA, [city]);
const d = (value: string) => new Decimal(value);

let admin: AdminSql;
let chart: AccountNode[];
let bank: string;
let bankCode: string;
const account = (code: string) => chart.find((a) => a.code === code)!.id;
const category = async (name: string) => (await listCategories(as.owner)).find((c) => c.name === name)!.id;
const journalId = async (number: string) => (await admin<{ id: string }[]>`select id from public.journals where tenant_id = ${tenantA} and document_number = ${number}`)[0].id;
const journalLines = async (number: string) =>
  (
    await admin<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id = ${tenantA} and j.document_number = ${number} order by l.line_no`
  ).map((r) => r.line);
async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const moneyOut = async (date: string, accountCode: string, amount: string) =>
  (await recordMoneyInOut(as.owner, { direction: "out", date, moneyAccountId: bank, otherAccountId: account(accountCode), amount, party: "A seller", reference: "", memo: "" })).number;
const asset = (number: string, more: Record<string, unknown> = {}) => ({ name: "An asset", branchId: "", residual: "", depreciationBefore: "", ...more, sourceJournalId: number });
const register = async (who: TenantContext, source: string, more: Record<string, unknown>) => registerAsset(who, asset(await journalId(source), more));
const charged = async (number: string) =>
  (
    await admin<{ line: string }[]>`
      select f.name || ' ' || trim_scale(l.amount)::text as line from public.depreciation_run_lines l join public.depreciation_runs r on r.id = l.run_id
      join public.fixed_assets f on f.id = l.asset_id where r.tenant_id = ${tenantA} and r.number = ${number} order by f.name`
  ).map((r) => r.line);
const ids: Record<string, string> = {};

describe.skipIf(!hasDb)("fixed assets", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${city}, ${tenantA}, 'City', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: scopedId, email: scoped.email, role: "accountant", branch_ids: [city], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: asB.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    for (const [tenant, who] of [
      [tenantA, as.owner],
      [tenantB, asB],
    ] as const) {
      await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenant}, false, 'trading', ${who.userId})`;
      await setBaseCurrency(who, { code: "PKR", name: "Pakistani Rupee" });
      await seedAccounts(who, "trading");
      await openFiscalYear(who, { month: "7", year: "2026" });
    }
    chart = await listAccounts(as.owner);
    bank = (await addCashBankAccount(as.owner, { kind: "bank", name: "HBL current account" })).id;
    bankCode = (await admin<{ code: string }[]>`select code from public.accounts where id = ${bank}`)[0].code;
    await recordMoneyInOut(as.owner, { direction: "in", date: "2026-07-01", moneyAccountId: bank, otherAccountId: account("3100"), amount: "5000000", party: "The owner", reference: "", memo: "" });
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("gives every company the account for a disposal's gain or loss", async () => {
    expect(chart.find((a) => a.code === "4210")).toMatchObject({ name: "Gain or loss on disposal of fixed assets", type: "income", controlType: "asset_disposal" });
  });

  it("sets up categories on accounts no other form keeps, for an owner or an accountant", async () => {
    await expect(addUsualCategories(as.auditor)).rejects.toThrow("Only an owner or an accountant");
    await expect(addUsualCategories(scoped)).rejects.toThrow("works in every branch");
    expect(await addUsualCategories(as.accountant)).toBe(3);
    expect(await addUsualCategories(as.accountant)).toBe(0);
    expect((await listCategories(as.auditor)).map((c) => [c.name, c.cost, c.accumulated, c.expense])).toEqual([
      ["Furniture and fixtures", "1510 Furniture and fixtures", "1590 Accumulated depreciation", "5320 Depreciation"],
      ["Office equipment and computers", "1520 Office equipment and computers", "1590 Accumulated depreciation", "5320 Depreciation"],
      ["Vehicles", "1530 Vehicles", "1590 Accumulated depreciation", "5320 Depreciation"],
    ]);
    // Stock is kept by its own documents; an expense is not where cost stands; a name twice.
    await expect(addCategory(as.owner, { name: "Stock", costAccountId: account("1300"), accumulatedAccountId: account("1590"), expenseAccountId: account("5320") })).rejects.toThrow("no other form keeps");
    await expect(addCategory(as.owner, { name: "Rented", costAccountId: account("5230"), accumulatedAccountId: account("1590"), expenseAccountId: account("5320") })).rejects.toThrow("no other form keeps");
    await expect(addCategory(as.owner, { name: "vehicles", costAccountId: account("1530"), accumulatedAccountId: account("1590"), expenseAccountId: account("5320") })).rejects.toThrow("already there");
    expect(await codeOf(as.salesperson, sql`select app.add_fixed_asset_category('X1', ${account("1510")}::uuid, ${account("1590")}::uuid, ${account("5320")}::uuid)`)).toBe("42501");
    expect(await codeOf(as.owner, sql`insert into public.fixed_asset_categories (tenant_id, name, cost_account_id, accumulated_account_id, expense_account_id, created_by) values (${tenantA}, 'Sneaky', ${account("1510")}, ${account("1590")}, ${account("5320")}, ${userIds.owner})`)).toBe("42501");
  });

  it("puts purchases on the register up to what their journal put on the cost account", async () => {
    const van = await moneyOut("2026-07-10", "1530", "1200000");
    expect((await listUnregistered(as.accountant)).map((u) => [u.number, u.account, u.left.toFixed(0)])).toEqual([[van, "1530 Vehicles", "1200000"]]);
    // More than the journal put there, and depreciation before with money out.
    await expect(register(as.accountant, van, { categoryId: await category("Vehicles"), name: "Suzuki Bolan", boughtOn: "2026-07-10", cost: "1200000.01", lifeMonths: "60" })).rejects.toThrow("already on the register");
    await expect(register(as.accountant, van, { categoryId: await category("Vehicles"), name: "Suzuki Bolan", boughtOn: "2026-07-10", cost: "1200000", lifeMonths: "60", depreciationBefore: "100" })).rejects.toThrow("opening balances or a journal by hand");
    // A category whose cost account the journal did not touch.
    await expect(register(as.accountant, van, { categoryId: await category("Furniture and fixtures"), name: "Desk", boughtOn: "2026-07-10", cost: "100", lifeMonths: "60" })).rejects.toThrow("already on the register");
    ids.van = await register(as.accountant, van, { categoryId: await category("Vehicles"), name: "Suzuki Bolan", branchId: city, boughtOn: "2026-07-10", cost: "1200000", lifeMonths: "60", residual: "120000" });
    expect(await listUnregistered(as.owner)).toEqual([]);

    // Furniture brought in by a journal by hand, with its depreciation so far.
    const sourceJournal = await withTenant(userIds.accountant, tenantA, (tx) =>
      postBacked(tx, as.accountant, { date: "2026-07-01", memo: "Furniture brought in" }, [
        { accountId: account("1510"), debit: d("300000") },
        { accountId: account("1590"), credit: d("60000") },
        { accountId: account("3100"), credit: d("240000") },
      ]),
    );
    await expect(registerAsset(as.owner, asset(sourceJournal, { categoryId: await category("Furniture and fixtures"), name: "Office furniture", boughtOn: "2022-07-01", cost: "300000", lifeMonths: "120", depreciationBefore: "60000.01" }))).rejects.toThrow("up to what that journal put");
    ids.furniture = await registerAsset(as.owner, asset(sourceJournal, { categoryId: await category("Furniture and fixtures"), name: "Office furniture", boughtOn: "2022-07-01", cost: "300000", lifeMonths: "120", depreciationBefore: "60000" }));
    // The same form sent twice is one asset.
    const key = randomUUID();
    const printerSource = await moneyOut("2026-09-10", "1510", "10000");
    const printer = { ...asset(await journalId(printerSource), { categoryId: await category("Furniture and fixtures"), name: "Printer stand", boughtOn: "2026-09-10", cost: "10000", lifeMonths: "1", residual: "1000" }), clientKey: key };
    ids.printer = await registerAsset(as.owner, printer);
    expect(await registerAsset(as.owner, printer)).toBe(ids.printer);

    // Roles, another company, and a journal that cannot stand behind an asset.
    await expect(registerAsset(as.auditor, printer)).rejects.toThrow("Only an owner or an accountant");
    expect(await codeOf(as.salesperson, sql`select app.register_fixed_asset(null, ${await category("Vehicles")}::uuid, 'X', null, '2026-07-10', 1, 12, 0, ${await journalId(van)}::uuid, 0)`)).toBe("42501");
    await addUsualCategories(asB);
    const vehiclesB = (await listCategories(asB)).find((c) => c.name === "Vehicles")!.id;
    expect(await codeOf(asB, sql`select app.register_fixed_asset(null, ${vehiclesB}::uuid, 'Not mine', null, '2026-07-10', 1, 12, 0, ${await journalId(van)}::uuid, 0)`)).toBe("SE416");
    expect(await codeOf(asB, sql`select app.register_fixed_asset(null, ${await category("Vehicles")}::uuid, 'Not mine', null, '2026-07-10', 1, 12, 0, ${await journalId(van)}::uuid, 0)`)).toBe("SE412");
    expect(await codeOf(as.owner, sql`select app.register_fixed_asset(null, ${await category("Vehicles")}::uuid, 'Later', null, '2099-01-01', 1, 12, 0, ${await journalId(van)}::uuid, 0)`)).toBe("SE414");
    expect(await codeOf(as.owner, sql`select app.register_fixed_asset(null, ${await category("Vehicles")}::uuid, 'Odd', null, '2026-07-10', 100, 12, 100, ${await journalId(van)}::uuid, 0)`)).toBe("SE415");
  });

  it("depreciates every asset once a month in one journal, catching up and never past cost less residual", async () => {
    expect(await listRunnableMonths(as.owner, "2026-12-03")).toEqual(["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]);
    expect(await runDepreciation(as.accountant, "2026-07-01")).toBe("DP-2627-00001");
    // Suzuki: (1,200,000 - 120,000) / 60 = 18,000. Furniture: 300,000 / 120 = 2,500.
    expect(await charged("DP-2627-00001")).toEqual(["Office furniture 2500", "Suzuki Bolan 18000"]);
    expect(await journalLines("DP-2627-00001")).toEqual(["5320 20500 / 0", "1590 0 / 20500"]);
    const [journal] = await admin<{ journal_date: string; branch_id: string | null }[]>`select journal_date::text, branch_id from public.journals where tenant_id = ${tenantA} and document_number = 'DP-2627-00001'`;
    expect(journal).toEqual({ journal_date: "2026-07-31", branch_id: null });
    expect((await admin`select 1 from public.audit_log where tenant_id = ${tenantA} and action = 'depreciation.run'`).length).toBe(1);

    // Never twice; never a month that has not ended; never a month before one already run.
    await expect(runDepreciation(as.owner, "2026-07-01")).rejects.toThrow("already been run");
    await expect(runDepreciation(as.owner, "2026-12-01")).rejects.toThrow("not ended");
    // September before August: August's share is caught up. The printer stand's one month is all
    // of its cost less residual (9,000).
    expect(await runDepreciation(as.owner, "2026-09-01")).toBe("DP-2627-00002");
    expect(await charged("DP-2627-00002")).toEqual(["Office furniture 5000", "Printer stand 9000", "Suzuki Bolan 36000"]);
    await expect(runDepreciation(as.owner, "2026-08-01")).rejects.toThrow("later month");
    expect(await codeOf(as.owner, sql`select app.run_depreciation('2026-08-01'::date)`)).toBe("SE425");
    // A locked month.
    const [october] = await admin<{ id: string }[]>`select id from public.fiscal_periods where tenant_id = ${tenantA} and starts_on = '2026-10-01'`;
    await setPeriodLocked(as.owner, october.id, true);
    await expect(runDepreciation(as.accountant, "2026-10-01")).rejects.toThrow("locked");
    await setPeriodLocked(as.owner, october.id, false);
    // Roles.
    await expect(runDepreciation(as.auditor, "2026-10-01")).rejects.toThrow("Only an owner or an accountant");
    expect(await codeOf(as.salesperson, sql`select app.run_depreciation('2026-10-01'::date)`)).toBe("42501");
    expect(await codeOf(scoped, sql`select app.run_depreciation('2026-10-01'::date)`)).toBe("42501");

    // A computer bought in August and put on the register late: caught up from August.
    const computer = await moneyOut("2026-08-05", "1520", "90000");
    ids.computer = await register(as.owner, computer, { categoryId: await category("Office equipment and computers"), name: "Dell laptop", boughtOn: "2026-08-05", cost: "90000", lifeMonths: "36" });
    expect(await runDepreciation(as.owner, "2026-10-01")).toBe("DP-2627-00003");
    // The printer stand has had all it will ever have: nothing more.
    expect(await charged("DP-2627-00003")).toEqual(["Dell laptop 7500", "Office furniture 2500", "Suzuki Bolan 18000"]);
    expect(await runDepreciation(as.owner, "2026-11-01")).toBe("DP-2627-00004");
    expect(await charged("DP-2627-00004")).toEqual(["Dell laptop 2500", "Office furniture 2500", "Suzuki Bolan 18000"]);
    expect((await getAsset(as.auditor, ids.printer))!.accumulated.toFixed(0)).toBe("9000");
    expect((await getAsset(as.auditor, ids.furniture))!.accumulated.toFixed(0)).toBe("72500");
  });

  it("cancels only the latest month, by a reversal, and the month can be run again", async () => {
    const runs = await listRuns(as.owner);
    const november = runs.find((r) => r.number === "DP-2627-00004")!;
    const october = runs.find((r) => r.number === "DP-2627-00003")!;
    expect(await codeOf(as.owner, sql`select app.cancel_depreciation_run(${october.id}::uuid, 'Not the latest')`)).toBe("SE425");
    await expect(cancelRun(as.owner, november.id, "")).rejects.toThrow("Say why");
    await cancelRun(as.accountant, november.id, "Sold the van in November");
    await expect(cancelRun(as.accountant, november.id, "Again")).rejects.toThrow("already been cancelled");
    const [reversal] = await admin<{ lines: string; date: string }[]>`
      select r.journal_date::text as date, (select string_agg(a.code || ' ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text, ', ' order by l.line_no) from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = r.id) as lines
      from public.depreciation_runs x join public.journals r on r.id = x.reversal_journal_id where x.id = ${november.id}`;
    expect(reversal).toEqual({ date: "2026-11-30", lines: "5320 0 / 23000, 1590 23000 / 0" });
    expect((await getAsset(as.owner, ids.van))!.accumulated.toFixed(0)).toBe("72000");
  });

  it("sells or writes off an asset with its gain or loss, not depreciated in the month it goes", async () => {
    // A month already depreciated, and a month before it not run.
    await expect(disposeAsset(as.owner, ids.van, { date: "2026-10-31", kind: "sold", proceeds: "1100000", moneyAccountId: bank })).rejects.toThrow("charged on it for October 2026");
    await expect(disposeAsset(as.owner, ids.van, { date: "2026-11-20", kind: "sold", proceeds: "", moneyAccountId: bank })).rejects.toThrow("what it was sold for");
    // Sold for 1,100,000 with 72,000 of depreciation: a loss of 28,000.
    const key = randomUUID();
    const sale = { date: "2026-11-20", kind: "sold", proceeds: "1100000", moneyAccountId: bank, memo: "To a dealer", clientKey: key };
    expect(await disposeAsset(as.accountant, ids.van, sale)).toBe("AD-2627-00001");
    expect(await disposeAsset(as.accountant, ids.van, sale)).toBe("AD-2627-00001");
    expect(await journalLines("AD-2627-00001")).toEqual(["1590 72000 / 0", `${bankCode} 1100000 / 0`, "4210 28000 / 0", "1530 0 / 1200000"]);
    const van = (await getAsset(as.auditor, ids.van))!;
    expect([van.status, van.disposal!.gain.toFixed(0), van.disposal!.accumulated.toFixed(0)]).toEqual(["disposed", "-28000", "72000"]);
    await expect(disposeAsset(as.owner, ids.van, { date: "2026-11-21", kind: "written_off" })).rejects.toThrow("no longer on the register");
    // Written off: its cost less depreciation is a loss.
    expect(await disposeAsset(as.owner, ids.computer, { date: "2026-11-25", kind: "written_off", memo: "Stolen" })).toBe("AD-2627-00002");
    expect(await journalLines("AD-2627-00002")).toEqual(["1590 7500 / 0", "4210 82500 / 0", "1520 0 / 90000"]);
    // A run that charged a disposed asset stays.
    const october = (await listRuns(as.owner)).find((r) => r.number === "DP-2627-00003")!;
    expect(await codeOf(as.owner, sql`select app.cancel_depreciation_run(${october.id}::uuid, 'Try')`)).toBe("SE428");
    // November again: the two that went are not depreciated in the month they went.
    expect(await runDepreciation(as.owner, "2026-11-01")).toBe("DP-2627-00005");
    expect(await charged("DP-2627-00005")).toEqual(["Office furniture 2500"]);
    expect((await admin`select 1 from public.audit_log where tenant_id = ${tenantA} and action = 'fixed_asset.dispose'`).length).toBe(2);
    expect(await codeOf(as.salesperson, sql`select app.dispose_fixed_asset(null, ${ids.printer}::uuid, '2026-11-30', 'written_off', 0, null, null)`)).toBe("42501");
    // A desk bought in August and put on the register only now, after November was run: what was due
    // up to October (3 x 1,000) is charged in the disposal's own journal.
    const desk = await moneyOut("2026-08-01", "1510", "12000");
    const deskId = await register(as.owner, desk, { categoryId: await category("Furniture and fixtures"), name: "Desk", boughtOn: "2026-08-01", cost: "12000", lifeMonths: "12" });
    expect(await disposeAsset(as.owner, deskId, { date: "2026-11-29", kind: "written_off" })).toBe("AD-2627-00003");
    expect(await journalLines("AD-2627-00003")).toEqual(["5320 3000 / 0", "4210 9000 / 0", "1510 0 / 12000"]);
    expect((await getAsset(as.owner, deskId))!.disposal!.accumulated.toFixed(0)).toBe("3000");
  });

  it("takes an asset off the register only before any depreciation", async () => {
    const chair = await moneyOut("2026-11-28", "1510", "5000");
    const id = await register(as.owner, chair, { categoryId: await category("Furniture and fixtures"), name: "Chair", boughtOn: "2026-11-28", cost: "5000", lifeMonths: "60" });
    await expect(removeAsset(as.owner, ids.furniture, "Wrong")).rejects.toThrow("Depreciation has been charged");
    await removeAsset(as.accountant, id, "Entered twice");
    expect((await getAsset(as.owner, id))!.status).toBe("removed");
    // An asset whose purchase journal is reversed afterwards is no longer depreciated and cannot go.
    const lamp = await withTenant(userIds.accountant, tenantA, (tx) =>
      postBacked(tx, as.accountant, { date: "2026-11-28", memo: "Lamp" }, [
        { accountId: account("1510"), debit: d("2000") },
        { accountId: account("3100"), credit: d("2000") },
      ]),
    );
    const lampId = await registerAsset(as.owner, asset(lamp, { categoryId: await category("Furniture and fixtures"), name: "Lamp", boughtOn: "2026-11-28", cost: "2000", lifeMonths: "12" }));
    await withTenant(userIds.accountant, tenantA, (tx) => reverseBacked(tx, as.accountant, lamp, { date: "2026-11-29", memo: "Entered by mistake" }));
    expect(await admin`select 1 from app.depreciation_due(${tenantA}, '2026-12-01') where asset_id = ${lampId}`).toHaveLength(0);
    await expect(disposeAsset(as.owner, lampId, { date: "2026-11-30", kind: "written_off" })).rejects.toThrow("cancelled or reversed");
    await removeAsset(as.owner, lampId, "Its purchase was reversed");
    // The chair's purchase is waiting for the register again.
    expect((await listUnregistered(as.owner)).map((u) => [u.number, u.left.toFixed(0)])).toEqual([[chair, "5000"]]);
  });

  it("gives the register as at a day, by category, agreeing with the books, with the difference shown", async () => {
    const august = await getRegister(as.auditor, "2026-08-31");
    expect(august.categories.map((c) => [c.category, c.cost.toFixed(0), c.accumulated.toFixed(0)])).toEqual([
      // The desk was in use then; its depreciation reached the books only when it went.
      ["Furniture and fixtures", "312000", "62500"],
      ["Office equipment and computers", "90000", "0"],
      ["Vehicles", "1200000", "18000"],
    ]);
    expect([august.costDifference.toFixed(0), august.accumulatedDifference.toFixed(0)]).toEqual(["0", "0"]);
    const november = await getRegister(as.owner, "2026-11-30");
    expect(november.categories.flatMap((c) => c.assets.map((a) => [a.name, a.cost.toFixed(0), a.accumulated.toFixed(0), a.bookValue.toFixed(0)]))).toEqual([
      ["Office furniture", "300000", "72500", "227500"],
      ["Printer stand", "10000", "9000", "1000"],
    ]);
    // The chair taken off the register is still in the books: the difference line shows it.
    expect([november.booksCost.toFixed(0), november.cost.toFixed(0), november.costDifference.toFixed(0)]).toEqual(["315000", "310000", "5000"]);
    expect([november.booksAccumulated.toFixed(0), november.accumulated.toFixed(0), november.accumulatedDifference.toFixed(0)]).toEqual(["81500", "81500", "0"]);
    await expect(getRegister(as.salesperson, "2026-11-30")).rejects.toThrow("Only an owner, an accountant or an auditor");
    await expect(getRegister(scoped, "2026-11-30")).rejects.toThrow("works in every branch");
  });
});
