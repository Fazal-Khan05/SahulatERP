import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { recordExpense } from "@/modules/cash-bank/commands";
import { savePlan } from "@/modules/commissions/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { saveAdjustmentDraft } from "@/modules/inventory/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { postManualJournal, saveDraft } from "@/modules/manual-journals/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import { saveEmployee } from "@/modules/payroll/commands";
import { saveOrderDraft } from "@/modules/purchasing/commands";
import { saveReceiptDraft } from "@/modules/receipts/commands";
import { saveSalesDraft } from "@/modules/sales/commands";
import { createWarehouse } from "@/modules/warehouses/commands";
import { sendPendingInvitations } from "../../../scripts/lib/invitations.mjs";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { changeMember, createBranch, inviteMember, setMemberAccess, setMemberActive } from "./commands";
import { listActivity, listMembers, listPendingInvitations, loadWorkspace } from "./queries";
import { AREAS, can, type Area, type AreaLimits, type Level, type MemberRole, type TenantContext } from "./rules";

// One person's own permissions against a real database, through the app's own path (app_runtime,
// withTenant, row-level security): a company with something in every area, an accountant whose
// areas are taken away one by one, and an invitation tick. What the app would refuse first is
// asked of the database directly, as a query made past the app would be. That every table and
// function is covered at all is in areas.db.test.ts. Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-access-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const ctx = (role: MemberRole, tenantId = tenantA): TenantContext => {
  const userId = randomUUID();
  return { userId, email: `${role}-${userId.slice(0, 6)}@access.test`, tenantId, tenantName: "x", role, branchIds: null };
};
const owner = ctx("owner");
const secondOwner = ctx("owner");
const accountant = ctx("accountant");
const auditor = ctx("auditor");
const manager = ctx("sales_manager");
const keeper = ctx("warehouse_manager");
const seller = ctx("salesperson");
const ownerB = ctx("owner", tenantB);
const everyone = [owner, secondOwner, accountant, auditor, manager, keeper, seller, ownerB];
const DAY = "2026-10-20";
const HIDDEN = Object.fromEntries(AREAS.map((area) => [area, "none"])) as AreaLimits;

let admin: AdminSql;
let karachi: string;
let lahore: string;
let receiptId: string;
let orderId: string;
let expenseFile: string;
let companyFile: string;
let deliveryFile: string;

const run = <T>(who: TenantContext, statement: ReturnType<typeof sql>) => withTenant(who.userId, who.tenantId, async (tx) => (await tx.execute(statement)) as unknown as T[]);
async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await run(who, statement);
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const count = async (who: TenantContext, table: string) => (await run<{ n: number }>(who, sql`select count(*)::int as n from ${sql.raw(`public.${table}`)}`))[0].n;
/** Puts someone's choices in place without the screen's rule that sales needs customers, so that one area can be asked about alone. */
const give = (who: TenantContext, limits: AreaLimits | null, mayInvite = false) =>
  admin`update public.memberships set area_limits = ${limits === null ? null : admin.json(limits)}, may_invite = ${mayInvite} where tenant_id = ${who.tenantId} and user_id = ${who.userId}`;
const stored = async (who: TenantContext) =>
  (await admin<{ limits: AreaLimits | null; may_invite: boolean; role: string }[]>`select area_limits as limits, may_invite, role::text from public.memberships where tenant_id = ${who.tenantId} and user_id = ${who.userId}`)[0];
const access = (who: TenantContext, choices: Partial<Record<Area, Level>>, mayInvite = false) => setMemberAccess(owner, { userId: who.userId, role: who.role, choices, mayInvite });
const auditOf = (entityId: string) => admin<{ action: string; actor: string | null; role: string | null; before: unknown; after: unknown }[]>`
  select action, actor_user_id::text as actor, actor_role::text as role, before, after from public.audit_log where entity_id = ${entityId} order by at, id`;
const account = async (code: string) => (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = ${code}`)[0].id;
const invited = async (email: string) => (await admin<{ id: string; role: string; branch_ids: string[] | null; area_limits: AreaLimits | null; status: string }[]>`select id, role::text, branch_ids, area_limits, status::text from public.invitations where tenant_id = ${tenantA} and email = ${email}`)[0];

/** One table of each area that a full accountant or the auditor finds something in. */
const HOLDS: Record<Area, string> = {
  sales: "sales_documents",
  customers: "customers",
  items: "items",
  receipts: "receipts",
  purchases: "suppliers",
  inventory: "stock_adjustments",
  cash_bank: "expenses",
  payroll: "employees",
  commissions: "commission_plans",
  accounts: "manual_journals",
  settings: "audit_log",
};
/** A function of each area that changes something, called for a row that is not there: with the area it gets past the check at its start and stops at its own refusal. */
const NOWHERE = "00000000-0000-4000-8000-000000000000";
const CHANGES: Partial<Record<Area, ReturnType<typeof sql>>> = {
  sales: sql`select app.post_sales_invoice(${NOWHERE}::uuid)`,
  receipts: sql`select app.record_customer_refund(${NOWHERE}::uuid, ${NOWHERE}::uuid, ${DAY}::date, ${NOWHERE}::uuid, 1, null, null)`,
  purchases: sql`select app.post_supplier_bill(${NOWHERE}::uuid)`,
  inventory: sql`select app.post_stock_adjustment(${NOWHERE}::uuid)`,
  cash_bank: sql`select app.cancel_expense(${NOWHERE}::uuid, ${DAY}::date, 'x')`,
  payroll: sql`select app.issue_staff_loan(${NOWHERE}::uuid, ${DAY}::date, 1, 1, ${NOWHERE}::uuid, null)`,
  accounts: sql`select app.reverse_journal(${NOWHERE}::uuid, ${DAY}::date, 'x')`,
};

describe.skipIf(!hasDb)("one person's own permissions", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${owner.userId}), (${tenantB}, ${PREFIX + " B"}, ${ownerB.userId})`;
    await admin`insert into public.memberships ${admin(everyone.map((who) => ({ tenant_id: who.tenantId, user_id: who.userId, email: who.email, role: who.role, branch_ids: null, created_by: owner.userId })))}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenantA}, false, 'trading', ${owner.userId})`;
    await admin`select app.seed_tax_defaults(${tenantA}, ${owner.userId})`;
    karachi = (await createBranch(owner, "Karachi")).id;
    lahore = (await createBranch(owner, "Lahore")).id;
    await setBaseCurrency(owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(owner, "trading");
    await openFiscalYear(owner, { month: "7", year: "2026" });

    // Something in every area, each made by the accountant while they still had everything.
    const warehouseId = (await createWarehouse(owner, { name: "Main", branchId: karachi })).id;
    const unit = (await addUnit(accountant, { code: "pc", name: "Piece" })).id;
    const itemId = (await createItem(accountant, { code: "H-1", name: "Helmet", unit, category: "", defaultPrice: "100", reorderLevel: "" })).id;
    const customerId = (await createParty(accountant, "customer", { name: "Faisal Motors" })).id;
    const supplierId = (await createParty(accountant, "supplier", { name: "Lahore Parts", supplierType: "aop" })).id;
    await saveSalesDraft(accountant, null, { kind: "order", date: DAY, customerId, warehouseId, lines: [{ itemId, quantity: "1", unitPrice: "100" }] });
    const cash = await account("1111");
    receiptId = (await saveReceiptDraft(accountant, null, { date: DAY, customerId, method: "cash", accountId: cash, amount: "50", reference: "", chequeNumber: "", chequeBank: "", chequeDate: "", allocations: [] })).id;
    orderId = (await saveOrderDraft(accountant, null, { date: DAY, supplierId, warehouseId, expectedOn: "", supplierReference: "", note: "", lines: [{ itemId, unitId: "", quantity: "1", unitCost: "60" }] })).id;
    await saveAdjustmentDraft(accountant, "opening", null, { date: DAY, warehouseId, note: "", lines: [{ itemCode: "H-1", direction: "in", quantity: "5", unitCost: "60" }] });
    const expense = await recordExpense(accountant, { date: DAY, accountId: cash, payee: "Workshop", lines: [{ accountId: await account("5270"), description: "Repair", amount: "25" }] } as Parameters<typeof recordExpense>[1]);
    await saveEmployee(owner, null, { code: "E-1", name: "Imran Qureshi", designation: "Clerk", province: "sindh", payBasis: "monthly", joinedOn: "2026-07-01", eobi: "", socialSecurity: "", userId: "" });
    await savePlan(owner, null, { name: "Standard", kind: "flat", rate: "2", target: "0", multiplier: "1", teamRate: "0", from: DAY } as Parameters<typeof savePlan>[2]);
    const { id: journal } = await saveDraft(accountant, null, { date: DAY, memo: "Capital", branchId: "", lines: [{ accountId: await account("5320"), description: "", debit: "500", credit: "" }, { accountId: await account("3100"), description: "", debit: "", credit: "500" }] });
    await postManualJournal(accountant, journal);

    // A receipt of that expense, a file of the company's own, and the signed receipt of a sale.
    const files = [randomUUID(), randomUUID(), randomUUID()];
    [expenseFile, companyFile, deliveryFile] = files;
    await admin`insert into public.files ${admin(files.map((id) => ({ id, tenant_id: tenantA, storage_key: `${tenantA}/${id}`, name: "x.pdf", content_type: "application/pdf", size_bytes: 10, status: "stored", stored_at: new Date(), created_by: owner.userId })))}`;
    await admin`insert into public.expense_receipts (tenant_id, expense_id, file_id, created_by) values (${tenantA}, ${expense.id}, ${expenseFile}, ${owner.userId})`;
    await admin`insert into public.delivery_receipts (tenant_id, document_id, file_id, created_by) select ${tenantA}, d.id, ${deliveryFile}, ${owner.userId} from public.sales_documents d where d.tenant_id = ${tenantA}`;
  }, 240_000);

  // Every test starts from people with no choices of their own.
  beforeEach(async () => {
    await admin`update public.memberships set area_limits = null, may_invite = false where tenant_id = ${tenantA}`;
  });

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("changes nothing for a person with no choices", async () => {
    for (const area of AREAS) {
      expect(await count(auditor, HOLDS[area]), area).toBeGreaterThan(0);
      if (area !== "settings") expect(await count(accountant, HOLDS[area]), area).toBeGreaterThan(0);
    }
    const workspace = await loadWorkspace(accountant.userId, tenantA);
    expect(workspace.active).toMatchObject({ limits: null, mayInvite: false });
  });

  it("hides one area at a time, in the tables themselves, and nothing else with it", async () => {
    for (const who of [accountant, auditor]) {
      for (const hidden of AREAS) {
        if (who === accountant && hidden === "settings") continue;
        await give(who, { [hidden]: "none" });
        for (const area of AREAS) {
          if (who === accountant && area === "settings") continue;
          const found = await count(who, HOLDS[area]);
          if (area === hidden) expect(found, `${who.role} without ${hidden}: ${HOLDS[area]}`).toBe(0);
          else expect(found, `${who.role} without ${hidden}: ${HOLDS[area]}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("refuses every change in an area that is view only or hidden, and allows it again when given back", async () => {
    for (const level of ["view", "none"] as const) {
      for (const area of AREAS) {
        if (area === "settings") continue;
        await give(accountant, { [area]: level });
        const change = CHANGES[area];
        if (change) expect(await codeOf(accountant, change), `${area} ${level}`).toBe("42501");
      }
      // Those that first take hold of the row they are about: refused for a row that is there.
      await give(accountant, { receipts: level, purchases: level });
      expect(await codeOf(accountant, sql`select app.post_receipt(${receiptId}::uuid)`)).toBe("42501");
      expect(await codeOf(accountant, sql`select app.submit_purchase_order(${orderId}::uuid)`)).toBe("42501");
      await give(accountant, { customers: level, items: level, purchases: level });
      expect(await codeOf(accountant, sql`insert into public.customers (tenant_id, name, registration_type, credit_days, created_by, updated_by) values (${tenantA}, 'X', 'unregistered', 0, ${accountant.userId}, ${accountant.userId})`)).toBe("42501");
      // A change or a delete finds no row to touch: the policies hide it from both.
      expect(await run(accountant, sql`update public.customers set name = 'Changed' where tenant_id = ${tenantA} returning id`)).toEqual([]);
      expect(await run(accountant, sql`update public.items set name = 'Changed' where tenant_id = ${tenantA} returning id`)).toEqual([]);
      expect(await run(accountant, sql`delete from public.purchase_orders where tenant_id = ${tenantA} returning id`)).toEqual([]);
      expect(await count(accountant, "customers")).toBe(level === "view" ? 1 : 0);
    }
    await give(accountant, null);
    for (const [area, change] of Object.entries(CHANGES)) expect(await codeOf(accountant, change), area).not.toBe("42501");
  });

  it("shows without Accounts and reports only the ledger lines the person's other areas are about", async () => {
    const lines = () => run<{ control: string | null }>(accountant, sql`select a.control_type as control from public.journal_lines l join public.accounts a on a.id = l.account_id`);
    const all = (await lines()).length;
    expect(all).toBeGreaterThan(3);
    await give(accountant, { accounts: "none" });
    expect((await lines()).map((l) => l.control)).toEqual(["cash"]);
    // The journal those lines belong to, and no other.
    expect(await count(accountant, "journals")).toBe(1);
    await give(accountant, { accounts: "none", cash_bank: "none" });
    expect(await lines()).toEqual([]);
    expect(await count(accountant, "journals")).toBe(0);
    expect(await codeOf(accountant, sql`select * from app.ledger_totals(${DAY}::date, ${DAY}::date, null, '{cash}'::text[])`)).toBe("42501");
  });

  it("shows a file only with the area it belongs to, in the list and in the file store", async () => {
    const seen = async (who: TenantContext) => (await run<{ id: string }>(who, sql`select id from public.files`)).map((f) => f.id).sort();
    const store = (who: TenantContext, name: string, need: string) =>
      admin.begin(async (tx) => {
        await tx`select set_config('request.jwt.claim.sub', ${who.userId}, true)`;
        return (await tx<{ ok: boolean }[]>`select app.storage_may(${name}, ${need}) as ok`)[0].ok;
      });
    const [receipt, company, delivery] = [expenseFile, companyFile, deliveryFile].map((id) => `${tenantA}/${id}`);
    expect(await seen(auditor)).toEqual([expenseFile, companyFile, deliveryFile].sort());
    expect(await seen(accountant)).toEqual([expenseFile]);
    await give(auditor, { sales: "none" });
    expect(await seen(auditor)).toEqual([expenseFile, companyFile].sort());
    expect([await store(auditor, delivery, "view"), await store(auditor, receipt, "view")]).toEqual([false, true]);
    expect(await count(auditor, "delivery_receipts")).toBe(0);
    await give(auditor, { cash_bank: "none" });
    expect(await seen(auditor)).toEqual([companyFile, deliveryFile].sort());
    expect([await store(auditor, receipt, "view"), await store(auditor, company, "view")]).toEqual([false, true]);
    await give(auditor, { settings: "none" });
    expect(await seen(auditor)).toEqual([expenseFile, deliveryFile].sort());
    expect([await store(auditor, receipt, "view"), await store(auditor, company, "view")]).toEqual([true, false]);
    // Bringing a file: with Cash and bank or Sales to edit, not to view.
    const bring = (id: string) => sql`insert into public.files (id, tenant_id, storage_key, name, content_type, size_bytes, created_by) values (${id}::uuid, ${tenantA}, ${`${tenantA}/${id}`}, 'r.pdf', 'application/pdf', 10, ${accountant.userId})`;
    await give(accountant, { sales: "none" });
    expect(await codeOf(accountant, bring(randomUUID()))).toBeUndefined();
    expect(await store(accountant, `${tenantA}/${randomUUID()}`, "edit")).toBe(true);
    await give(accountant, { cash_bank: "view", sales: "view" });
    expect(await codeOf(accountant, bring(randomUUID()))).toBe("42501");
    expect(await codeOf(accountant, sql`select app.attach_delivery_receipt(${NOWHERE}::uuid, ${NOWHERE}::uuid)`)).toBe("42501");
    expect(await codeOf(accountant, sql`select app.remove_delivery_receipt(${NOWHERE}::uuid, ${NOWHERE}::uuid)`)).toBe("42501");
    expect(await store(accountant, `${tenantA}/${randomUUID()}`, "edit")).toBe(false);
    // Having brought a file shows it only until it is attached: after that its area decides.
    await admin`update public.files set created_by = ${accountant.userId} where id = ${deliveryFile}`;
    await give(accountant, { sales: "none" });
    expect(await seen(accountant)).not.toContain(deliveryFile);
    expect(await store(accountant, delivery, "view")).toBe(false);
    await give(accountant, { payroll: "none" });
    expect(await seen(accountant)).toContain(deliveryFile);
    expect(await store(accountant, delivery, "view")).toBe(true);
    await admin`update public.files set created_by = ${owner.userId} where id = ${deliveryFile}`;
    // Another company's file, and no company's.
    expect(await store(ownerB, receipt, "view")).toBe(false);
    expect(await store(owner, `${tenantB}/${randomUUID()}`, "edit")).toBe(false);
  });

  it("is what the owner chose, from the next transaction on, with who, before and after in the log", async () => {
    await access(accountant, { payroll: "none", sales: "view", items: "edit" }, true);
    expect(await stored(accountant)).toEqual({ limits: { payroll: "none", sales: "view" }, may_invite: true, role: "accountant" });
    const { active } = await loadWorkspace(accountant.userId, tenantA);
    expect(active).toMatchObject({ limits: { payroll: "none", sales: "view" }, mayInvite: true });
    expect(can(active!, "payroll.read")).toBe(false);
    expect(can(active!, "sales.read")).toBe(true);
    expect(can(active!, "sales.manage")).toBe(false);
    expect(await count(accountant, "employees")).toBe(0);
    expect((await listMembers(owner)).find((m) => m.userId === accountant.userId)).toMatchObject({ limits: { payroll: "none", sales: "view" }, mayInvite: true });
    const log = (await auditOf(accountant.userId)).filter((a) => a.action === "member.access");
    expect(log).toEqual([
      {
        action: "member.access",
        actor: owner.userId,
        role: "owner",
        before: { email: accountant.email, role: "accountant", limits: null, mayInvite: false },
        after: { email: accountant.email, role: "accountant", limits: { payroll: "none", sales: "view" }, mayInvite: true },
      },
    ]);
    // Saving the same again writes nothing; saving everything as the role has it leaves no choices.
    await access(accountant, { payroll: "none", sales: "view" }, true);
    expect((await auditOf(accountant.userId)).filter((a) => a.action === "member.access")).toHaveLength(1);
    await access(accountant, { payroll: "edit" });
    expect(await stored(accountant)).toEqual({ limits: null, may_invite: false, role: "accountant" });
    expect((await listActivity(owner)).map((a) => a.action)).toContain("member.access");
  });

  it("never lets anyone but an owner change it, nor an owner for themselves or another owner", async () => {
    const set = (user: string, limits: string | null, mayInvite = false) => sql`select app.set_member_access(${user}::uuid, (select role from public.memberships where user_id = ${user}::uuid), ${limits}::jsonb, ${mayInvite})`;
    await give(accountant, { payroll: "none" }, true);
    for (const who of [accountant, auditor, manager, keeper, seller]) {
      await expect(setMemberAccess(who, { userId: seller.userId, role: "salesperson", choices: {}, mayInvite: true })).rejects.toThrow("Only an owner can change members.");
      for (const user of [who.userId, seller.userId, owner.userId]) expect(await codeOf(who, set(user, null, true))).toBe("42501");
      expect(await codeOf(who, sql`update public.memberships set area_limits = null where user_id = ${who.userId}`)).toBe("42501");
    }
    expect(await stored(accountant)).toMatchObject({ limits: { payroll: "none" } });
    // An owner: not themselves, not another owner, not a member of another company.
    await expect(setMemberAccess(owner, { userId: owner.userId, role: "owner", choices: HIDDEN, mayInvite: false })).rejects.toThrow("You cannot change your own permissions.");
    expect(await codeOf(owner, set(owner.userId, '{"sales":"none"}'))).toBe("SE082");
    await expect(setMemberAccess(owner, { userId: secondOwner.userId, role: "owner", choices: HIDDEN, mayInvite: false })).rejects.toThrow("An owner can always do everything.");
    expect(await codeOf(owner, set(secondOwner.userId, '{"sales":"none"}'))).toBe("SE511");
    expect(await codeOf(ownerB, set(accountant.userId, null))).toBe("SE081");
    // Choices made for a role the person no longer has.
    expect(await codeOf(owner, sql`select app.set_member_access(${accountant.userId}::uuid, 'salesperson', null, false)`)).toBe("SE515");
    expect(await codeOf(owner, sql`select app.set_member_access(${accountant.userId}::uuid, null, null, false)`)).toBe("SE515");
    // Not even written past every function: the table itself refuses.
    await expect(admin`insert into public.memberships (tenant_id, user_id, email, role, area_limits, created_by) values (${tenantA}, ${randomUUID()}, 'x@access.test', 'accountant', '[]', ${owner.userId})`).rejects.toThrow(/limits_shape/);
    await admin`update public.memberships set area_limits = ${admin.json(HIDDEN)}, may_invite = true where user_id = ${owner.userId}`;
    expect(await stored(owner)).toEqual({ limits: null, may_invite: false, role: "owner" });
    // The log cannot be made to say it happened.
    for (const action of ["member.access", "member.invite", "member.add", "invitation.cancel"]) expect(await codeOf(owner, sql`insert into public.audit_log (tenant_id, actor_user_id, actor_role, action, entity) values (${tenantA}, ${owner.userId}, 'owner', ${action}, 'member')`), action).toBe("42501");
  });

  it("never gives more than the role has, to an auditor above all", async () => {
    const set = (who: TenantContext, limits: unknown, mayInvite = false) => codeOf(owner, sql`select app.set_member_access(${who.userId}::uuid, ${who.role}::public.member_role, ${JSON.stringify(limits)}::jsonb, ${mayInvite})`);
    await expect(access(auditor, { sales: "edit" })).rejects.toThrow("Auditor has at most");
    await expect(access(auditor, {}, true)).rejects.toThrow("An auditor only looks");
    expect(await set(auditor, { sales: "edit" })).toBe("SE510");
    expect(await set(auditor, {}, true)).toBe("SE512");
    expect(await set(keeper, { payroll: "view" })).toBe("SE510");
    for (const wrong of [{ nothing: "view" }, { sales: "all" }, { sales: null }, { sales: 2 }, ["sales"], "sales"]) expect(await set(accountant, wrong), JSON.stringify(wrong)).toBe("SE510");
    // Written into the row by hand, more than the role has still gives nothing.
    await give(auditor, { sales: "edit", settings: "edit" });
    expect(await codeOf(auditor, CHANGES.sales!)).toBe("42501");
    await give(keeper, { payroll: "edit", accounts: "edit" });
    expect(await count(keeper, "employees")).toBe(0);
    expect(await count(keeper, "journals")).toBe(0);
    // The choices were made for the role the screen showed.
    await expect(setMemberAccess(owner, { userId: keeper.userId, role: "accountant", choices: { sales: "view" }, mayInvite: false })).rejects.toThrow("role has changed");
    // A screen that would be full of blanks is not offered.
    await expect(access(accountant, { customers: "none" })).rejects.toThrow("Sales needs Customers.");
  });

  it("never opens the posting engine, a locked period or the log by a tick", async () => {
    await give(accountant, { settings: "edit", payroll: "none" }, true);
    expect(await codeOf(accountant, sql`update public.journals set memo = 'x'`)).toBe("42501");
    expect(await codeOf(accountant, sql`insert into public.journal_lines (tenant_id) values (${tenantA})`)).toBe("42501");
    expect(await codeOf(accountant, sql`update public.audit_log set action = 'x'`)).toBe("42501");
    expect(await count(accountant, "audit_log")).toBe(0);
    expect(await run(accountant, sql`update public.fiscal_periods set locked_at = null where tenant_id = ${tenantA} returning id`)).toEqual([]);
  });

  it("shows in the activity log only the rows of the areas a person has", async () => {
    const seen = async () => new Set((await listActivity({ ...auditor, limits: (await stored(auditor)).limits })).map((a) => a.action.split(".")[0]));
    const all = await seen();
    for (const word of ["employee", "commission_plan", "expense", "supplier", "branch"]) expect(all, word).toContain(word);
    await give(auditor, { payroll: "none", cash_bank: "none" });
    const less = await seen();
    for (const word of ["employee", "expense"]) expect(less, word).not.toContain(word);
    for (const word of ["commission_plan", "supplier", "branch"]) expect(less, word).toContain(word);
    // A kind of row nobody has given an area is shown to nobody who is limited.
    await admin`insert into public.audit_log (tenant_id, action, entity) values (${tenantA}, 'zz_unknown.kind', 'x')`;
    expect(await run(auditor, sql`select 1 from public.audit_log where action = 'zz_unknown.kind'`)).toEqual([]);
    expect(await run(owner, sql`select 1 from public.audit_log where action = 'zz_unknown.kind'`)).toHaveLength(1);
  });

  it("shows of the opening balances only those of the areas a person has, and what goods cost only with Inventory", async () => {
    const entry = randomUUID();
    const [customer] = await admin<{ id: string }[]>`select id from public.customers where tenant_id = ${tenantA}`;
    const [supplier] = await admin<{ id: string }[]>`select id from public.suppliers where tenant_id = ${tenantA}`;
    const rows = [["account", { account_id: await account("1111") }], ["receivable", { customer_id: customer.id, document_number: "O-1", document_date: "2026-06-30" }], ["payable", { supplier_id: supplier.id, document_number: "O-2", document_date: "2026-06-30" }]] as const;
    // A draft opening is enough: the policy is about the rows.
    const kinds = async (limits: AreaLimits | null) => {
      await give(accountant, limits);
      return (await run<{ kind: string }>(accountant, sql`select case when customer_id is not null then 'customer' when supplier_id is not null then 'supplier' else 'account' end as kind from public.opening_balances order by 1`)).map((r) => r.kind);
    };
    await admin`insert into public.opening_entries ${admin({ id: entry, tenant_id: tenantA, opening_date: "2026-07-01", created_by: owner.userId, updated_by: owner.userId })}`;
    for (const [kind, of] of rows) await admin`insert into public.opening_balances ${admin({ tenant_id: tenantA, opening_entry_id: entry, kind, debit: kind === "payable" ? "0" : "10", credit: kind === "payable" ? "10" : "0", created_by: owner.userId, ...of })}`;
    try {
      expect(await kinds(null)).toEqual(["account", "customer", "supplier"]);
      expect(await kinds({ accounts: "none" })).toEqual(["customer", "supplier"]);
      expect(await kinds({ accounts: "none", receipts: "none" })).toEqual(["supplier"]);
      expect(await kinds({ accounts: "none", purchases: "none" })).toEqual(["customer"]);
      expect(await kinds({ accounts: "none", purchases: "none", receipts: "none" })).toEqual([]);
    } finally {
      await admin`delete from public.opening_balances where opening_entry_id = ${entry}`;
      await admin`delete from public.opening_entries where id = ${entry}`;
    }
    const costs = async () => (await admin<{ text: string }[]>`select prosrc as text from pg_proc where proname = 'sales_analysis'`)[0].text;
    expect(await costs()).toContain("v_cost := v_role IN ('owner', 'accountant', 'auditor') AND app.may('{inventory}', 'view');");
  });

  it("keeps away what was taken when the role changes, takes the tick back, and says so in the log", async () => {
    await access(manager, { receipts: "none" }, true);
    await changeMember(owner, { userId: manager.userId, role: "accountant", branchIds: null });
    expect(await stored(manager)).toEqual({ limits: { receipts: "none" }, may_invite: false, role: "accountant" });
    expect((await auditOf(manager.userId)).filter((a) => a.action === "member.access").at(-1)).toMatchObject({ before: { role: "sales_manager", mayInvite: true }, after: { role: "accountant", mayInvite: false } });
    await changeMember(owner, { userId: manager.userId, role: "sales_manager", branchIds: null });
    await give(manager, null);

    await access(keeper, { purchases: "none" }, true);
    await changeMember(owner, { userId: keeper.userId, role: "auditor", branchIds: null });
    // The tick goes; the area stays away.
    expect(await stored(keeper)).toEqual({ limits: { purchases: "none" }, may_invite: false, role: "auditor" });
    await changeMember(owner, { userId: keeper.userId, role: "owner", branchIds: null });
    expect(await stored(keeper)).toEqual({ limits: null, may_invite: false, role: "owner" });
    const last = (await auditOf(keeper.userId)).filter((a) => a.action === "member.access").at(-1);
    expect(last).toMatchObject({ actor: owner.userId, before: { role: "auditor", limits: { purchases: "none" } }, after: { role: "owner", limits: null } });
    await changeMember(owner, { userId: keeper.userId, role: "warehouse_manager", branchIds: null });
  });

  describe("inviting", () => {
    const ask = (who: TenantContext, email: string, role: MemberRole, branchIds: string[] | null = null, limits: unknown = null) =>
      codeOf(who, sql`select app.invite_member(${email}, ${role}::public.member_role, ${branchIds === null ? null : `{${branchIds.join(",")}}`}::uuid[], ${limits === null ? null : JSON.stringify(limits)}::jsonb)`);
    const as = async (who: TenantContext): Promise<TenantContext> => {
      const { active } = await loadWorkspace(who.userId, who.tenantId);
      return { ...who, role: active!.role, branchIds: active!.branchIds, limits: active!.limits, mayInvite: active!.mayInvite };
    };

    it("is an owner's, or that of a person with the tick, and of nobody else", async () => {
      for (const who of [accountant, auditor, manager, keeper, seller]) {
        await expect(inviteMember(who, { email: "no@access.test", role: "salesperson", branchIds: null })).rejects.toThrow("Only an owner, or someone the owner allows");
        expect(await ask(who, "no@access.test", "salesperson")).toBe("42501");
      }
      // The table itself takes a row from an owner alone, tick or no tick.
      await give(manager, null, true);
      expect(await codeOf(manager, sql`insert into public.invitations (tenant_id, email, role, created_by) values (${tenantA}, 'no@access.test', 'owner', ${manager.userId})`)).toBe("42501");
      expect(await invited("no@access.test")).toBeUndefined();
      const { id } = await inviteMember(await as(manager), { email: "New.Seller@Access.test", role: "salesperson", branchIds: null });
      expect(await invited("new.seller@access.test")).toMatchObject({ id, role: "salesperson", area_limits: null, status: "pending" });
      expect(await auditOf(id)).toEqual([{ action: "member.invite", actor: manager.userId, role: "sales_manager", before: null, after: { email: "new.seller@access.test", role: "salesperson", branchIds: null, limits: null } }]);
      // They see the ones they made; an owner sees all.
      await inviteMember(owner, { email: "by-owner@access.test", role: "auditor", branchIds: null, choices: { payroll: "none" } });
      expect((await listPendingInvitations(await as(manager))).map((i) => i.email)).toEqual(["new.seller@access.test"]);
      expect((await listPendingInvitations(owner)).map((i) => i.email)).toEqual(expect.arrayContaining(["new.seller@access.test", "by-owner@access.test"]));
      expect((await invited("by-owner@access.test")).area_limits).toEqual({ payroll: "none" });
      // Not the members list, which stays with an owner and an auditor.
      await expect(listMembers(await as(manager))).rejects.toThrow("Only an owner or an auditor");
      expect(await count(manager, "memberships")).toBe(1);
    });

    it("never gives a role, a branch or an area the person inviting does not have", async () => {
      await give(manager, { receipts: "none", items: "view", commissions: "none" }, true);
      for (const role of ["owner", "accountant", "auditor", "recovery_officer", "warehouse_manager", "payroll_administrator"] as const) {
        await expect(inviteMember(await as(manager), { email: "more@access.test", role, branchIds: null })).rejects.toThrow("a role that does no more than yours");
        expect(await ask(manager, "more@access.test", role), role).toBe("SE512");
      }
      // Their own limits go with it, whatever is asked for past the app.
      await inviteMember(await as(manager), { email: "peer@access.test", role: "sales_manager", branchIds: null, choices: { sales: "view" } });
      expect((await invited("peer@access.test")).area_limits).toEqual({ sales: "view", receipts: "none", items: "view", commissions: "none" });
      expect(await ask(manager, "peer2@access.test", "sales_manager", null, { items: "edit", receipts: "edit" })).toBeUndefined();
      expect((await invited("peer2@access.test")).area_limits).toEqual({ receipts: "none", items: "view", commissions: "none" });
      expect(await ask(manager, "peer3@access.test", "salesperson", null, { items: "edit" })).toBe("SE510");
      // Branches: only their own.
      await changeMember(owner, { userId: manager.userId, role: "sales_manager", branchIds: [karachi] });
      expect(await ask(manager, "b@access.test", "salesperson", null)).toBe("SE513");
      expect(await ask(manager, "b@access.test", "salesperson", [karachi, lahore])).toBe("SE513");
      expect(await ask(manager, "b@access.test", "salesperson", [])).toBe("SE513");
      await expect(inviteMember(await as(manager), { email: "b@access.test", role: "salesperson", branchIds: [lahore] })).rejects.toThrow("Choose from the branches you work in.");
      expect(await ask(manager, "b@access.test", "salesperson", [karachi])).toBeUndefined();
      await changeMember(owner, { userId: manager.userId, role: "sales_manager", branchIds: null });
      expect(await ask(manager, seller.email.toUpperCase(), "salesperson")).toBe("SE514");
      expect(await ask(manager, "no address", "salesperson")).toBe("SE513");
      await expect(ask(owner, "o@access.test", "owner", null, { sales: "none" })).resolves.toBe("SE511");
    });

    it("cancels what a person has invited but nobody has joined on, when their own access is changed", async () => {
      await give(manager, null, true);
      const { id } = await inviteMember(await as(manager), { email: "waiting@access.test", role: "sales_manager", branchIds: null });
      const { id: owners } = await inviteMember(owner, { email: "owners@access.test", role: "accountant", branchIds: null });
      await setMemberAccess(owner, { userId: manager.userId, role: "sales_manager", choices: { items: "view" }, mayInvite: true });
      expect((await invited("waiting@access.test")).status).toBe("cancelled");
      expect((await auditOf(id)).at(-1)).toMatchObject({ action: "invitation.cancel", actor: owner.userId, after: { email: "waiting@access.test", status: "cancelled" } });
      expect((await invited("owners@access.test")).status).toBe("pending");
      expect((await auditOf(owners)).map((a) => a.action)).toEqual(["member.invite"]);
      // The same when they are deactivated, and an address can be invited again afterwards.
      const again = await inviteMember(await as(manager), { email: "waiting@access.test", role: "salesperson", branchIds: null });
      await setMemberActive(owner, manager.userId, false);
      expect((await admin<{ status: string }[]>`select status::text from public.invitations where id = ${again.id}`)[0].status).toBe("cancelled");
      expect(await ask(manager, "late@access.test", "salesperson")).toBe("42501");
      await setMemberActive(owner, manager.userId, true);
    });

    it("gives the person who joins the access that was chosen, and never the tick", async () => {
      await admin`update public.invitations set status = 'cancelled' where tenant_id = ${tenantA} and status = 'pending'`;
      await give(manager, { items: "view" }, true);
      const email = `joins-${tenantA.slice(0, 8)}@access.test`;
      await inviteMember(await as(manager), { email, role: "sales_manager", branchIds: null, choices: { receipts: "view" } });
      const userId = randomUUID();
      // A database on this computer has no list of sign-ins: nobody has an account yet.
      const sender = Object.assign((text: TemplateStringsArray, ...values: never[]) => (text[0].includes("from auth.users") ? Promise.resolve([]) : admin(text, ...values)), { begin: admin.begin, json: admin.json }) as unknown as AdminSql;
      const results = await sendPendingInvitations({ sql: sender, tenantIds: [tenantA], inviteUser: async () => userId });
      expect(results).toMatchObject([{ email, outcome: "invited" }]);
      const joined = { ...ctx("sales_manager"), userId, email };
      expect(await stored(joined)).toEqual({ limits: { receipts: "view", items: "view" }, may_invite: false, role: "sales_manager" });
      expect(await ask(joined, "next@access.test", "salesperson")).toBe("42501");
      // One left waiting by someone who may not make it, however it got there, brings nobody in.
      await admin`insert into public.invitations (tenant_id, email, role, created_by) values (${tenantA}, 'left@access.test', 'owner', ${seller.userId})`;
      expect(await sendPendingInvitations({ sql: sender, tenantIds: [tenantA], inviteUser: () => Promise.reject(new Error("asked for an account")) })).toMatchObject([{ email: "left@access.test", outcome: "failed", reason: "whoever made it may no longer invite someone to this role" }]);
      // Nor does an owner make one past the function that writes the log.
      expect(await codeOf(owner, sql`insert into public.invitations (tenant_id, email, role, created_by) values (${tenantA}, 'direct@access.test', 'salesperson', ${owner.userId})`)).toBe("42501");
    });
  });
});
