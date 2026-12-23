import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { todayIso } from "@/lib/format";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import { postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import { listCheques } from "@/modules/receipts/queries";
import { resolveModules, type MemberRole, type TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { getAlertLines } from "./queries";
import type { AlertKey, AlertLine } from "./rules";

// Home's "Approvals and alerts" against a real database: the count behind each line, what a member
// limited to one branch is shown, and the roles that see nothing. Data goes in with SQL (the
// documents are only read here); the two cheques go through the app's own commands. Skipped
// without the database URLs.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-alerts-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const tenantC = randomUUID();
const roles: MemberRole[] = ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager", "recovery_officer", "payroll_administrator"];
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<MemberRole, string>;
const northAccountant = randomUUID();
const ownerB = randomUUID();
const ownerC = randomUUID();
const mainBranch = randomUUID();
const northBranch = randomUUID();
const mainStore = randomUUID();
const northStore = randomUUID();
const ctx = (userId: string, tenantId: string, role: MemberRole, branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@alerts.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<MemberRole, TenantContext>;
const north = ctx(northAccountant, tenantA, "accountant", [northBranch]);
const other = ctx(ownerB, tenantB, "owner");
const TODAY = todayIso(new Date());
const plusDays = (days: number) => new Date(Date.UTC(+TODAY.slice(0, 4), +TODAY.slice(5, 7) - 1, +TODAY.slice(8, 10) + days)).toISOString().slice(0, 10);
const modules = resolveModules({});

let admin: AdminSql;
let khan: string;
let rider: string;
let zed: string;
let payer: string;
let supplier: string;
let seq = 0;

const lines = (who: TenantContext, on = modules) => getAlertLines(who, on, TODAY);
const byKey = (found: AlertLine[]) => Object.fromEntries(found.map((line) => [line.key, line])) as Partial<Record<AlertKey, AlertLine>>;
const counts = async (who: TenantContext) => Object.fromEntries((await lines(who)).map((line) => [line.key, line.count]));

async function invoice(customerId: string, branchId: string, store: string, due: string, total: string, status: "submitted" | "draft" = "submitted", ageDays = 0, createdBy = userIds.owner): Promise<void> {
  seq += 1;
  const number = status === "submitted" ? `SI-2026-${String(seq).padStart(5, "0")}` : null;
  await admin`
    insert into public.sales_documents (tenant_id, kind, status, number, document_date, due_date, customer_id, warehouse_id, branch_id, currency, taxed, prices_include_tax, total, gross_total, value_total,
      submitted_at, submitted_by, buyer_name, created_by, updated_by, created_at)
    values (${tenantA}, 'invoice', ${status}, ${number}, ${plusDays(-30)}, ${due}, ${customerId}, ${store}, ${branchId}, 'PKR', false, false, ${total}, ${total}, ${total},
      ${status === "submitted" ? admin`now()` : null}, ${status === "submitted" ? userIds.owner : null}, ${status === "submitted" ? "Buyer" : null}, ${createdBy}, ${createdBy}, now() - make_interval(days => ${ageDays}))`;
}
async function onHold(customerId: string, branchId: string, store: string, createdBy = userIds.owner): Promise<void> {
  await admin`
    insert into public.sales_documents (tenant_id, kind, status, document_date, customer_id, warehouse_id, branch_id, currency, taxed, prices_include_tax, total, gross_total, value_total, held_at, held_by, created_by, updated_by)
    values (${tenantA}, 'order', 'on_hold', ${TODAY}, ${customerId}, ${store}, ${branchId}, 'PKR', false, false, 9000, 9000, 9000, now(), ${createdBy}, ${createdBy}, ${createdBy})`;
}
async function bill(branchId: string, due: string | null, payable: string, status: "posted" | "draft" = "posted", ageDays = 0): Promise<void> {
  seq += 1;
  const number = status === "posted" ? `PB-2026-${String(seq).padStart(5, "0")}` : null;
  await admin`
    insert into public.supplier_bills (tenant_id, status, number, bill_date, due_date, supplier_id, branch_id, supplier_invoice_no, amount, total, withheld, payable, posted_at, posted_by, created_by, updated_by, created_at)
    values (${tenantA}, ${status}, ${number}, ${plusDays(-20)}, ${due}, ${supplier}, ${branchId}, ${"S-" + seq}, ${payable}, ${payable}, 0, ${status === "posted" ? payable : "0"},
      ${status === "posted" ? admin`now()` : null}, ${status === "posted" ? userIds.owner : null}, ${userIds.owner}, ${userIds.owner}, now() - make_interval(days => ${ageDays}))`;
}
async function count(store: string, ageDays: number): Promise<void> {
  await admin`insert into public.stock_counts (tenant_id, count_date, warehouse_id, created_by, updated_by, created_at) values (${tenantA}, ${plusDays(-ageDays)}, ${store}, ${userIds.owner}, ${userIds.owner}, now() - make_interval(days => ${ageDays}))`;
}
async function promise(customerId: string, madeOn: string, promisedOn: string, amount: string): Promise<void> {
  await admin`insert into public.payment_promises (tenant_id, customer_id, amount, made_on, promised_on, created_by) values (${tenantA}, ${customerId}, ${amount}, ${madeOn}, ${promisedOn}, ${userIds.recovery_officer})`;
}
async function stock(itemId: string, store: string, quantity: string): Promise<void> {
  await admin`insert into public.stock_balances (tenant_id, item_id, warehouse_id, quantity) values (${tenantA}, ${itemId}, ${store}, ${quantity})`;
}

describe.skipIf(!hasDb)("alerts on Home", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB}), (${tenantC}, ${PREFIX + " C"}, ${ownerC})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${mainBranch}, ${tenantA}, 'Main', ${userIds.owner}), (${northBranch}, ${tenantA}, 'North', ${userIds.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${mainStore}, ${tenantA}, ${mainBranch}, 'Main store', ${userIds.owner}), (${northStore}, ${tenantA}, ${northBranch}, 'North store', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: northAccountant, email: north.email, role: "accountant", branch_ids: [northBranch], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: other.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenantA}, false, 'trading', ${userIds.owner})`;
    await setBaseCurrency(as.owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(as.owner, "trading");
    await openFiscalYear(as.owner, { month: "7", year: "2026" });
    const piece = (await addUnit(as.owner, { code: "pc", name: "Piece" })).id;
    khan = (await createParty(as.owner, "customer", { name: "Khan Autos", code: "C-001", creditDays: "30" })).id;
    rider = (await createParty(as.owner, "customer", { name: "Walk-in Rider", code: "C-002" })).id;
    zed = (await createParty(as.owner, "customer", { name: "Zed Traders", code: "C-003" })).id;
    payer = (await createParty(as.owner, "customer", { name: "Cheque Payer", code: "C-004" })).id;
    supplier = (await createParty(as.owner, "supplier", { name: "Import Co", code: "S-001" })).id;

    // Stock. Helmet (reorder 10): 4 in Main and 3 in North, 7 in all. Gloves (reorder 5): 50 in Main, 2 in North.
    // Cap (reorder 5) has none anywhere. Jacket has no reorder level; Scarf is archived.
    const helmet = (await createItem(as.owner, { code: "HL-1", name: "Helmet", unit: piece, defaultPrice: "1000" })).id;
    const gloves = (await createItem(as.owner, { code: "GL-1", name: "Gloves", unit: piece, defaultPrice: "300" })).id;
    const cap = (await createItem(as.owner, { code: "CP-1", name: "Cap", unit: piece, defaultPrice: "200" })).id;
    await createItem(as.owner, { code: "JK-1", name: "Jacket", unit: piece, defaultPrice: "900" });
    const scarf = (await createItem(as.owner, { code: "SC-1", name: "Scarf", unit: piece, defaultPrice: "100" })).id;
    await admin`update public.items set reorder_level = case id when ${helmet} then 10 else 5 end where id in (${helmet}, ${gloves}, ${cap}, ${scarf})`;
    await admin`update public.items set archived_at = now(), archived_by = ${userIds.owner} where id = ${scarf}`;
    await stock(helmet, mainStore, "4");
    await stock(helmet, northStore, "3");
    await stock(gloves, mainStore, "50");
    await stock(gloves, northStore, "2");

    // Receivables: Khan 10,000 due 10 days ago (Main) and 500 due 3 days ago (North); Rider 3,000 due yesterday (North);
    // Zed 1,000 not due for 5 days (Main).
    await invoice(khan, mainBranch, mainStore, plusDays(-10), "10000");
    await invoice(khan, northBranch, northStore, plusDays(-3), "500");
    await invoice(rider, northBranch, northStore, plusDays(-1), "3000");
    await invoice(zed, mainBranch, mainStore, plusDays(5), "1000");

    // Cheques from a customer who has promised nothing: 2,000 dated two days ago (to deposit) and 4,000 dated in five days (not yet).
    const cheque = async (date: string, amount: string, number: string) => {
      const draft = await saveReceiptDraft(as.recovery_officer, null, { date: TODAY, customerId: payer, method: "cheque", amount, chequeNumber: number, chequeBank: "Meezan Bank", chequeDate: date, allocations: [] });
      await postReceipt(as.recovery_officer, draft.id);
    };
    await cheque(plusDays(-2), "2000", "00000001");
    await cheque(plusDays(5), "4000", "00000002");

    // Promises: Khan due today and one broken 3 days ago (met by nothing) and one broken 40 days ago (too old to matter);
    // Rider due today and one for later; Zed due today.
    await promise(khan, plusDays(-5), TODAY, "2000");
    await promise(khan, plusDays(-10), plusDays(-3), "1000");
    await promise(khan, plusDays(-50), plusDays(-40), "1000");
    await promise(rider, plusDays(-1), TODAY, "100");
    await promise(rider, TODAY, plusDays(2), "100");
    await promise(zed, plusDays(-2), TODAY, "100");

    // Supplier bills: 5,000 overdue (Main); 2,000 due in 3 days (North); 800 due in 20 days; one with no due date; a draft.
    await bill(mainBranch, plusDays(-5), "5000");
    await bill(northBranch, plusDays(3), "2000");
    await bill(mainBranch, plusDays(20), "800");
    await bill(mainBranch, null, "700");
    // Drafts: bills 10 days old in each branch and one made today; invoices the same; counts the same.
    await bill(mainBranch, null, "0", "draft", 10);
    await bill(northBranch, null, "0", "draft", 10);
    await bill(mainBranch, null, "0", "draft", 0);
    await invoice(khan, mainBranch, mainStore, plusDays(10), "100", "draft", 10);
    await invoice(khan, northBranch, northStore, plusDays(10), "100", "draft", 10);
    await invoice(khan, mainBranch, mainStore, plusDays(10), "100", "draft", 0);
    await invoice(khan, mainBranch, mainStore, plusDays(10), "100", "draft", 8, userIds.salesperson);
    await count(mainStore, 10);
    await count(northStore, 10);
    await count(mainStore, 0);
    // Orders waiting for approval: one in Main, one in North, and one the salesperson wrote in Main.
    await onHold(khan, mainBranch, mainStore);
    await onHold(rider, northBranch, northStore);
    await onHold(zed, mainBranch, mainStore, userIds.salesperson);
  }, 300_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB, tenantC]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("gives the owner every line, each with its count and its figures", async () => {
    const found = byKey(await lines(as.owner));
    expect(Object.keys(found)).toEqual(["reorder", "overdue", "cheques", "promises", "bills", "orders", "draft-invoices", "draft-bills", "draft-counts"]);
    // Helmet (7 of 10) and Cap (none): Gloves hold 52 in all, Jacket has no level, Scarf is archived.
    expect(found.reorder?.count).toBe(2);
    // Khan and Rider; Zed's invoice is not due yet. 10,000 + 500 + 3,000.
    expect(found.overdue).toMatchObject({ count: 2, href: "/recovery/overdue" });
    expect(found.overdue?.amount?.toFixed(2)).toBe("13500.00");
    // The cheque dated two days ago; the one dated in five days is not.
    expect(found.cheques?.count).toBe(1);
    expect(found.cheques?.amount?.toFixed(2)).toBe("2000.00");
    // Due today: Khan, Rider and Zed's. Broken: Khan's of 3 days ago (not the 40-day-old one, not Rider's for later).
    expect(found.promises).toMatchObject({ count: 4, detail: "3 due today, 1 broken" });
    // 5,000 overdue and 2,000 due within 7 days; nothing for the one in 20 days or the one with no due date.
    expect(found.bills).toMatchObject({ count: 2, detail: expect.stringContaining("1 overdue, 1 due within 7 days") });
    expect(found.bills?.amount?.toFixed(2)).toBe("7000.00");
    expect(found.orders?.count).toBe(3);
    // Drafts over 7 days old: two invoices Khan has (Main, North) and the salesperson's of 8 days; a bill in each branch; a count in each.
    expect(found["draft-invoices"]?.count).toBe(3);
    expect(found["draft-bills"]?.count).toBe(2);
    expect(found["draft-counts"]?.count).toBe(2);
  });

  it("shows a member limited to North only what North holds", async () => {
    const found = byKey(await lines(north));
    // Helmet (3 of 10) and Gloves (2 of 5) in North's store, and Cap.
    expect(found.reorder?.count).toBe(3);
    // Khan's 500 and Rider's 3,000: the invoices North wrote.
    expect(found.overdue?.count).toBe(2);
    expect(found.overdue?.amount?.toFixed(2)).toBe("3500.00");
    // The cheque is whatever the cheques register shows this member.
    const register = await listCheques(north);
    expect(found.cheques?.count ?? 0).toBe(register.rows.filter((row) => row.chequeStage === "received" && (row.chequeDate ?? "") <= TODAY).length);
    // Khan and Rider still owe in North; Zed owes only in Main, so his promise is not shown.
    expect(found.promises).toMatchObject({ count: 3, detail: "2 due today, 1 broken" });
    expect(found.bills).toMatchObject({ count: 1, detail: expect.stringContaining("1 due within 7 days") });
    expect(found.bills?.amount?.toFixed(2)).toBe("2000.00");
    expect(found.orders?.count).toBe(1);
    expect(found["draft-invoices"]?.count).toBe(1);
    expect(found["draft-bills"]?.count).toBe(1);
    expect(found["draft-counts"]?.count).toBe(1);
  });

  it("shows each role only the lines it can already read", async () => {
    expect(Object.keys(byKey(await lines(as.payroll_administrator)))).toEqual([]);
    expect(Object.keys(byKey(await lines(as.warehouse_manager)))).toEqual(["reorder", "draft-counts"]);
    expect(await counts(as.warehouse_manager)).toEqual({ reorder: 2, "draft-counts": 2 });
    expect(Object.keys(byKey(await lines(as.recovery_officer)))).toEqual(["overdue", "cheques", "promises"]);
    expect(Object.keys(byKey(await lines(as.sales_manager)))).toEqual(["reorder", "overdue", "promises", "orders", "draft-invoices"]);
    // A salesperson sees what the database lets them see: the orders and drafts they wrote.
    expect(await counts(as.salesperson)).toEqual({ orders: 1, "draft-invoices": 1 });
    // The auditor reads everything the owner does.
    expect(await counts(as.auditor)).toEqual(await counts(as.owner));
    expect(await counts(as.accountant)).toEqual(await counts(as.owner));
  });

  it("shows nothing of a company the member does not belong to, and nothing for a module switched off", async () => {
    expect(await lines(other)).toEqual([]);
    // Someone claiming a company they are not a member of is refused by the database, not shown an empty list.
    await expect(lines(ctx(userIds.owner, tenantB, "owner"))).rejects.toThrow();
    const noSales = resolveModules({ sales: false, collections: false, commissions: false });
    expect(Object.keys(byKey(await lines(as.owner, noSales)))).toEqual(["reorder", "bills", "draft-bills", "draft-counts"]);
  });

  it("answers with a few hundred rows of each kind, quickly", async () => {
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${randomUUID()}, ${tenantC}, 'Main', ${ownerC})`;
    const [branch] = await admin<{ id: string }[]>`select id from public.branches where tenant_id = ${tenantC}`;
    const store = randomUUID();
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${store}, ${tenantC}, ${branch.id}, 'Store', ${ownerC})`;
    await admin`insert into public.memberships (tenant_id, user_id, email, role, branch_ids, created_by) values (${tenantC}, ${ownerC}, 'owner@alerts-c.test', 'owner', null, ${ownerC})`;
    await admin`insert into public.units (tenant_id, code, name, created_by) values (${tenantC}, 'pc', 'Piece', ${ownerC})`;
    await admin`insert into public.customers (tenant_id, name, code, created_by, updated_by) select ${tenantC}, 'Customer ' || g, 'C-' || g, ${ownerC}, ${ownerC} from generate_series(1, 150) g`;
    await admin`insert into public.suppliers (tenant_id, name, code, created_by, updated_by) values (${tenantC}, 'Supplier', 'S-1', ${ownerC}, ${ownerC})`;
    await admin`insert into public.items (tenant_id, code, name, base_unit_id, reorder_level, created_by, updated_by)
      select ${tenantC}, 'I-' || g, 'Item ' || g, (select id from public.units where tenant_id = ${tenantC}), 10, ${ownerC}, ${ownerC} from generate_series(1, 400) g`;
    await admin`insert into public.stock_balances (tenant_id, item_id, warehouse_id, quantity) select ${tenantC}, id, ${store}, 5 from public.items where tenant_id = ${tenantC}`;
    await admin`insert into public.sales_documents (tenant_id, kind, status, number, document_date, due_date, customer_id, warehouse_id, branch_id, currency, taxed, prices_include_tax, total, gross_total, value_total, submitted_at, submitted_by, buyer_name, created_by, updated_by)
      select ${tenantC}, 'invoice', 'submitted', 'SI-2026-' || lpad(g::text, 5, '0'), current_date - 60, current_date - 5, c.id, ${store}, ${branch.id}, 'PKR', false, false, 1000, 1000, 1000, now(), ${ownerC}, 'Buyer', ${ownerC}, ${ownerC}
      from generate_series(1, 400) g join lateral (select id from public.customers where tenant_id = ${tenantC} order by id offset (g % 150) limit 1) c on true`;
    await admin`insert into public.payment_promises (tenant_id, customer_id, amount, made_on, promised_on, created_by)
      select ${tenantC}, id, 500, current_date - 30, current_date - (row_number() over ())::int % 20, ${ownerC} from public.customers where tenant_id = ${tenantC}`;
    await admin`insert into public.supplier_bills (tenant_id, status, number, bill_date, due_date, supplier_id, branch_id, supplier_invoice_no, amount, total, withheld, payable, posted_at, posted_by, created_by, updated_by)
      select ${tenantC}, 'posted', 'PB-2026-' || lpad(g::text, 5, '0'), current_date - 20, current_date + (g % 14) - 7, s.id, ${branch.id}, 'X-' || g, 100, 100, 0, 100, now(), ${ownerC}, ${ownerC}, ${ownerC}
      from generate_series(1, 300) g cross join (select id from public.suppliers where tenant_id = ${tenantC}) s`;

    const who = ctx(ownerC, tenantC, "owner");
    const started = performance.now();
    const found = byKey(await lines(who));
    const took = performance.now() - started;
    expect(found.reorder?.count).toBe(400);
    expect(found.overdue?.count).toBe(150);
    expect(found.overdue?.amount?.toFixed(2)).toBe(new Decimal(400_000).toFixed(2));
    expect(found.bills?.count).toBeGreaterThan(100);
    expect(found.promises?.count).toBeGreaterThan(0);
    // The whole card in well under a second on a local database.
    expect(took).toBeLessThan(2000);
  }, 120_000);
});
