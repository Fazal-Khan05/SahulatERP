import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { approveCommission, payCommission } from "@/modules/commission-ledger/commands";
import { getEarned, getInvoiceCommission, listPayments } from "@/modules/commission-ledger/queries";
import { getCommissionStatement, listStatements } from "@/modules/commission-statements/queries";
import { savePlan, setManager } from "@/modules/commissions/commands";
import { listTeam } from "@/modules/commissions/queries";
import { postCreditNote, saveCreditNoteDraft, startCreditNote } from "@/modules/credit-notes/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import { saveEmployee } from "@/modules/payroll/commands";
import { getBalanceSummary } from "@/modules/recovery/balance-queries";
import { readBalanceFilter } from "@/modules/recovery/balance-rules";
import { getPrintableDocument } from "@/modules/sales-print/queries";
import { postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import { orderFromQuotation, postInvoice, saveInvoiceDraft, saveSalesDraft, startInvoice, submitSalesDocument } from "@/modules/sales/commands";
import { getSalesDocument, listSalesDocuments } from "@/modules/sales/queries";
import { getSalesReport } from "@/modules/sales-reports/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { seedStock } from "../../../tests/support/stock";
import { addSalesPerson, renameSalesPerson, setSalesPersonOffered } from "./commands";
import { getMyPersonId, listSalesPeople, listSalesTeam } from "./queries";

// Salespeople by code and name against a real database, through the app's own path: someone with no
// login sells, earns, has a sale taken back and is paid; a login given to them later sees what is
// theirs; and a signed-in salesperson sees exactly what they saw before. Skipped without the URLs.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-sales-team-test";
const tenant = randomUUID();
const other = randomUUID();
const logins = Object.fromEntries(["owner", "accountant", "sales_manager", "sara", "omar", "late", "spare", "payroll_administrator", "warehouse_manager", "stranger"].map((key) => [key, randomUUID()])) as Record<string, string>;
const branch = randomUUID();
const warehouse = randomUUID();
const ctx = (key: string, role: TenantContext["role"], tenantId = tenant): TenantContext => ({ userId: logins[key], email: `${key.replace("_", ".")}@sales-team.test`, tenantId, tenantName: "x", role, branchIds: null });
const owner = ctx("owner", "owner");
const accountant = ctx("accountant", "accountant");
const manager = ctx("sales_manager", "sales_manager");
const sara = ctx("sara", "salesperson");
const omar = ctx("omar", "salesperson");
const late = ctx("late", "salesperson");
const spare = ctx("spare", "salesperson");
const clerk = ctx("payroll_administrator", "payroll_administrator");
const keeper = ctx("warehouse_manager", "warehouse_manager");
const stranger = ctx("stranger", "owner", other);

let admin: AdminSql;
let lamp: string;
let shop: string;
let cash: string;
let nadeem: string;
let nadeemEmployee: string;

const employee = (over: Record<string, unknown>) => ({ province: "punjab", payBasis: "monthly", joinedOn: "2026-07-01", leftOn: "", userId: "", branchId: "", ...over });
const draft = (kind: "order" | "quotation", quantity: string, person: string | null) => ({
  kind,
  date: "2026-11-03",
  customerId: shop,
  warehouseId: warehouse,
  lines: [{ itemId: lamp, quantity, unitId: "", unitPrice: "", discountPercent: "", description: "" }],
  shares: person === null ? [] : [{ userId: person, percent: "100" }],
});
/** An invoice of so many lamps at 100, credited to one person, posted. */
async function sell(who: TenantContext, quantity: string, person: string | null): Promise<string> {
  const order = await saveSalesDraft(who, null, draft("order", quantity, person));
  await submitSalesDocument(who, order.id);
  const { id } = await startInvoice(who, order.id);
  const lines = (await getSalesDocument(who, id))!.lines;
  await saveInvoiceDraft(who, id, { date: "2026-11-03", lines: lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
  await postInvoice(who, id);
  return id;
}
async function payIn(invoice: string, amount: string): Promise<void> {
  const receipt = await saveReceiptDraft(accountant, null, { date: "2026-11-04", customerId: shop, method: "cash", accountId: cash, amount, allocations: [{ kind: "invoice", id: invoice, amount }] });
  await postReceipt(accountant, receipt.id);
}
async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const team = async () => (await listSalesTeam(owner)).map((p) => `${p.code} ${p.name}${p.offered ? "" : " (not offered)"}`).sort();
const personOf = async (employeeId: string) => (await admin<{ id: string; code: string; name: string }[]>`select id, code, name from public.sales_people where tenant_id = ${tenant} and employee_id = ${employeeId}`)[0];
const rowOf = async (id: string) => (await admin<{ code: string; name: string; employee_id: string | null; same_as: string | null }[]>`select code, name, employee_id, same_as from public.sales_people where tenant_id = ${tenant} and id = ${id}`)[0];
/** Every stored commission row of the company, as text. */
const ledger = async () => JSON.stringify([await admin`select * from public.commission_accruals where tenant_id = ${tenant} order by id`, await admin`select * from public.commission_movements where tenant_id = ${tenant} order by seq`, await admin`select * from public.journals where tenant_id = ${tenant} order by id`]);

describe.skipIf(!hasDb)("salespeople by code and name", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenant}, ${PREFIX}, ${logins.owner}), (${other}, ${PREFIX + " other"}, ${logins.stranger})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${branch}, ${tenant}, 'Main', ${logins.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${warehouse}, ${tenant}, ${branch}, 'Main store', ${logins.owner})`;
    await admin`insert into public.memberships ${admin([
      ...[owner, accountant, manager, sara, omar, late, spare, clerk, keeper].map((who) => ({ tenant_id: tenant, user_id: who.userId, email: who.email, role: who.role, branch_ids: null, created_by: logins.owner })),
      { tenant_id: other, user_id: logins.stranger, email: stranger.email, role: "owner", branch_ids: null, created_by: logins.stranger },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenant}, false, 'trading', ${logins.owner})`;
    await setBaseCurrency(owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(owner, "trading");
    await openFiscalYear(owner, { month: "7", year: "2026" });
    cash = (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenant} and code = '1111'`)[0].id;
    lamp = (await createItem(owner, { code: "LT-1", name: "Lamp", unit: (await addUnit(owner, { code: "pc", name: "Piece" })).id, defaultPrice: "100" })).id;
    shop = (await createParty(owner, "customer", { name: "Corner Shop", code: "C-001" })).id;
    await seedStock(admin, { tenantId: tenant, warehouseId: warehouse, userId: logins.owner, itemId: lamp, quantity: "100000", value: "5000000" });
    await savePlan(owner, null, { name: "Standard plan", kind: "flat", rate: "2", from: "2026-09-01", to: "" });
  }, 120_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenant, other]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("gives every member a code and a name, with the id of their login, and puts nobody on the payroll", async () => {
    const people = await listSalesTeam(owner);
    expect(people.find((p) => p.id === logins.sara)).toMatchObject({ code: "S-004", name: "Sara", offered: true, signsIn: true, role: "salesperson", onPayroll: false, email: sara.email });
    expect(people.find((p) => p.id === logins.sales_manager)).toMatchObject({ code: "S-003", name: "Sales Manager", offered: true });
    // Someone who signs in for other work has a row, because a sale with nobody on it is filed under whoever wrote it, and is not offered.
    expect(people.find((p) => p.id === logins.warehouse_manager)).toMatchObject({ offered: false });
    expect(await admin`select id from public.employees where tenant_id = ${tenant}`).toHaveLength(0);
  });

  it("is added to by the owner alone, by code and name, with no login and no payroll", async () => {
    await expect(addSalesPerson(manager, { name: "Bilal Ahmed" })).rejects.toThrow("Only the owner changes the sales team.");
    const bilal = await addSalesPerson(owner, { code: "", name: "Bilal Ahmed" });
    expect(bilal.code).toBe("S-010");
    await expect(addSalesPerson(owner, { code: "s-010", name: "Someone Else" })).rejects.toThrow("already has this code");
    await renameSalesPerson(owner, bilal.id, { code: "BIL", name: "Bilal A. Ahmed" });
    expect(await team()).toContain("BIL Bilal A. Ahmed");
    await setSalesPersonOffered(owner, bilal.id, false);
    await expect(saveSalesDraft(owner, null, draft("order", "1", bilal.id))).rejects.toThrow("Salesperson: BIL Bilal A. Ahmed is not offered for new sales.");
    await setSalesPersonOffered(owner, bilal.id, true);
    // Each change is in the audit log, with what it was before.
    const audit = await admin<{ action: string; before: { code?: string } | null; after: { code: string } }[]>`select action, before, after from public.audit_log where tenant_id = ${tenant} and entity = 'sales_person' order by at`;
    expect(audit.map((a) => a.action)).toEqual(["sales_person.create", "sales_person.update", "sales_person.stop", "sales_person.offer"]);
    expect(audit[1]).toMatchObject({ before: { code: "S-010" }, after: { code: "BIL" } });
    // The database refuses what the app does not ask for.
    expect(await codeOf(manager, sql`insert into public.sales_people (tenant_id, code, name, created_by, updated_by) values (${tenant}, 'X-1', 'Nobody', ${manager.userId}, ${manager.userId})`)).toBe("42501");
    expect(await codeOf(owner, sql`insert into public.sales_people (tenant_id, code, name, created_by, updated_by) values (${other}, 'X-1', 'Nobody', ${owner.userId}, ${owner.userId})`)).toBe("42501");
    expect(await codeOf(owner, sql`update public.sales_people set same_as = ${bilal.id} where tenant_id = ${tenant} and id = ${logins.sara}`)).toBe("42501");
    expect(await codeOf(owner, sql`delete from public.sales_people where tenant_id = ${tenant} and id = ${bilal.id}`)).toBe("42501");
    expect(await codeOf(manager, sql`select app.next_sales_person_code()`)).toBe("42501");
  });

  it("credits a sale to an employee with no login, who earns, has a return taken back, and is paid", async () => {
    nadeemEmployee = (await saveEmployee(clerk, null, employee({ code: "E-012", name: "Nadeem Akhtar", cnic: "3520112345671" }))).id;
    nadeem = (await personOf(nadeemEmployee)).id;
    expect((await listSalesPeople(sara)).find((p) => p.id === nadeem)).toMatchObject({ code: "E-012", name: "Nadeem Akhtar", offered: true, signsIn: false, email: null });
    // He has a plan of his own (5%), and reports to the sales manager, who earns 1% on the team.
    await savePlan(owner, null, { name: "Nadeem's plan", userId: nadeem, kind: "flat", rate: "5", from: "2026-09-01", to: "" });
    await savePlan(owner, null, { name: "Manager's plan", userId: logins.sales_manager, kind: "flat", rate: "0", teamRate: "1", from: "2026-09-01", to: "" });
    await setManager(owner, nadeem, logins.sales_manager);
    expect((await listTeam(owner)).find((m) => m.userId === nadeem)).toMatchObject({ label: "E-012 Nadeem Akhtar", role: null, managerUserId: logins.sales_manager, listed: true });

    const invoice = await sell(manager, "100", nadeem);
    expect((await getSalesDocument(owner, invoice))!.shares.map((s) => [s.userId, s.percent.toFixed()])).toEqual([[nadeem, "100"]]);
    // The printed invoice and the balance summary name him too, for whoever reads them.
    for (const who of [owner, accountant, manager]) expect((await getPrintableDocument(who, invoice))!.salesperson, who.role).toBe("E-012 Nadeem Akhtar");
    const owed = async (person: string | null) => (await getBalanceSummary(owner, readBalanceFilter({ on: "2026-11-03", ...(person ? { person } : {}) }, "2026-11-30"))).main.table;
    expect(JSON.stringify(await owed(null))).toContain("E-012 Nadeem Akhtar");
    expect(JSON.stringify(await owed(nadeem))).toContain("Corner Shop");
    expect(JSON.stringify(await owed(logins.omar))).not.toContain("Corner Shop");
    const earned = async () => (await getEarned(owner)).people.map((p) => `${p.name}: ${p.totals.earned.toFixed()} earned, ${p.totals.released.toFixed()} released, ${p.totals.paid.toFixed()} paid`);
    expect(await earned()).toEqual(["E-012 Nadeem Akhtar: 500 earned, 0 released, 0 paid", "S-003 Sales Manager: 100 earned, 0 released, 0 paid"]);

    // Ten of the hundred lamps come back.
    const { id: note } = await startCreditNote(accountant, invoice);
    const [line] = await admin<{ id: string }[]>`select id from public.sales_lines where document_id = ${invoice}`;
    await saveCreditNoteDraft(accountant, note, { date: "2026-11-03", lines: [{ sourceLineId: line.id, quantity: "10", damaged: "" }] });
    await postCreditNote(accountant, note);
    expect((await earned())[0]).toBe("E-012 Nadeem Akhtar: 450 earned, 0 released, 0 paid");
    await payIn(invoice, "9000");
    expect((await earned())[0]).toBe("E-012 Nadeem Akhtar: 450 earned, 450 released, 0 paid");

    const { accruals } = (await getInvoiceCommission(owner, invoice))!;
    await approveCommission(owner, accruals.filter((a) => a.userId === nadeem).map((a) => a.id));
    await payCommission(owner, nadeem, { date: "2026-11-05", accountId: cash });
    expect((await earned())[0]).toBe("E-012 Nadeem Akhtar: 450 earned, 450 released, 450 paid");
    expect((await listPayments(owner)).map((p) => `${p.name} ${p.amount.toFixed()}`)).toEqual(["E-012 Nadeem Akhtar 450"]);
    const [journal] = await admin<{ memo: string; debit: string; credit: string }[]>`
      select j.memo, sum(l.debit)::text as debit, sum(l.credit)::text as credit from public.journals j join public.journal_lines l on l.journal_id = j.id
      where j.tenant_id = ${tenant} and j.source_type = 'commission_payment' group by j.id`;
    expect(journal).toEqual({ memo: "Commission paid to E-012 Nadeem Akhtar", debit: "450.0000", credit: "450.0000" });

    const statement = (await getCommissionStatement(owner, nadeem, { from: "2026-11-01", to: "2026-11-30" }))!;
    expect(statement.person).toEqual({ userId: nadeem, name: "E-012 Nadeem Akhtar", own: false });
    expect([statement.statement.closing.earned, statement.statement.closing.released, statement.statement.closing.paid].map((a) => a.toFixed())).toEqual(["450", "450", "450"]);
    const report = await getSalesReport(owner, "sales-by-salesperson", { from: "2026-11-01", to: "2026-11-30", branchId: null });
    expect(JSON.stringify(report.rows[0])).toContain("E-012 Nadeem Akhtar");
    const register = await getSalesReport(owner, "sales-register", { from: "2026-11-01", to: "2026-11-30", branchId: null });
    // The credit note is his too.
    expect(register.rows.filter((r) => JSON.stringify(r).includes("E-012 Nadeem Akhtar"))).toHaveLength(2);
  });

  it("names no salesperson for a sale an accountant wrote with nobody credited, on the payroll or not, unless one is credited to them", async () => {
    const other = (await createParty(owner, "customer", { name: "Second Shop", code: "C-002" })).id;
    const first = shop;
    shop = other;
    try {
      await saveEmployee(owner, null, employee({ code: "E-040", name: "Asma Books", userId: logins.accountant }));
      const uncredited = await sell(accountant, "1", null);
      const row = async () => JSON.stringify((await getBalanceSummary(owner, readBalanceFilter({ on: "2026-11-03" }, "2026-11-30"))).main.table.rows.find((r) => JSON.stringify(r).includes("Second Shop")));
      expect((await getPrintableDocument(owner, uncredited))!.salesperson).toBeNull();
      expect(await row()).not.toContain("Asma");
      const credited = await sell(owner, "1", logins.accountant);
      expect((await getPrintableDocument(owner, credited))!.salesperson).toBe("E-040 Asma Books");
      expect(await row()).toContain("E-040 Asma Books");
    } finally {
      shop = first;
    }
  });

  it("leaves a signed-in salesperson seeing their own sales and commission, and nobody else's", async () => {
    const hers = await sell(sara, "10", logins.sara);
    const his = await sell(owner, "10", logins.omar);
    const seen = async (who: TenantContext) => (await withTenant(who.userId, who.tenantId, (tx) => tx.execute<{ id: string }>(sql`select id from public.sales_documents where kind = 'invoice'`))).map((r) => r.id);
    expect(await seen(sara)).toEqual([hers]);
    expect(await seen(omar)).toEqual([his]);
    expect((await getEarned(sara)).people.map((p) => p.userId)).toEqual([logins.sara]);
    expect((await listStatements(sara, { from: "2026-11-01", to: "2026-11-30" })).people.map((p) => p.userId)).toEqual([logins.sara]);
    expect(await getCommissionStatement(sara, nadeem, { from: "2026-11-01", to: "2026-11-30" })).toBeNull();
    expect(await getCommissionStatement(sara, logins.omar, { from: "2026-11-01", to: "2026-11-30" })).toBeNull();
    expect((await listSalesDocuments(omar, { kind: "order" } as never)).rows.length).toBe(1);
    // They choose from the team by name; nobody's address, CNIC or pay comes with it.
    expect((await listSalesPeople(sara)).every((p) => p.email === null)).toBe(true);
    expect(await withTenant(sara.userId, tenant, (tx) => tx.execute(sql`select id from public.employees`))).toHaveLength(0);
    // The warehouse is told of no one but itself, and another company of nobody here.
    const told = async (who: TenantContext) => (await withTenant(who.userId, who.tenantId, (tx) => tx.execute<{ person_id: string }>(sql`select person_id from app.sales_team()`))).map((r) => r.person_id);
    expect(await told(keeper)).toEqual([logins.warehouse_manager]);
    expect(await told(stranger)).toEqual([logins.stranger]);
    expect(await withTenant(stranger.userId, other, (tx) => tx.execute(sql`select id from public.sales_people where tenant_id = ${tenant}`))).toHaveLength(0);
    expect(await codeOf(stranger, sql`select * from app.commission_statement(${nadeem}, '2026-11-01', '2026-11-30')`)).toBe("42501");
  });

  it("gives someone who already sells a login: they see what is theirs, and no commission row changes", async () => {
    const before = await ledger();
    // The payroll administrator may link their own login only, and not to someone who sells.
    await expect(saveEmployee(clerk, nadeemEmployee, employee({ code: "E-012", name: "Nadeem Akhtar", userId: logins.payroll_administrator }))).rejects.toThrow("Only the owner can change which login they have");
    await saveEmployee(owner, nadeemEmployee, employee({ code: "E-012", name: "Nadeem Akhtar", userId: logins.late }));
    expect(await rowOf(logins.late)).toMatchObject({ same_as: nadeem, employee_id: null });
    expect(await getMyPersonId(late)).toBe(nadeem);
    expect((await getEarned(late)).people.map((p) => `${p.name} ${p.totals.earned.toFixed()}`)).toEqual(["E-012 Nadeem Akhtar 450"]);
    expect((await listStatements(late, { from: "2026-11-01", to: "2026-11-30" })).people.map((p) => p.userId)).toEqual([nadeem]);
    expect((await getCommissionStatement(late, nadeem, { from: "2026-11-01", to: "2026-11-30" }))!.person.own).toBe(true);
    expect((await listSalesDocuments(late, { kind: "invoice" } as never)).rows.length).toBe(1);
    // He is listed once, and not as the login; and he may write his own sales and post them.
    expect((await listSalesTeam(owner)).filter((p) => p.offered && p.name.startsWith("Nadeem"))).toHaveLength(1);
    await expect(saveSalesDraft(owner, null, draft("order", "1", logins.late))).rejects.toThrow("is not offered for new sales");
    const written = await saveSalesDraft(owner, null, draft("order", "1", nadeem));
    await submitSalesDocument(late, written.id);
    // Another salesperson still sees none of it.
    expect((await getEarned(omar)).people.map((p) => p.userId)).toEqual([logins.omar]);

    // The login is taken away again: it sees nothing of his, and he keeps everything.
    await saveEmployee(owner, nadeemEmployee, employee({ code: "E-012", name: "Nadeem Akhtar" }));
    expect(await rowOf(logins.late)).toMatchObject({ same_as: null });
    expect((await getEarned(late)).people).toEqual([]);
    expect((await listSalesDocuments(late, { kind: "invoice" } as never)).rows.length).toBe(0);
    expect((await personOf(nadeemEmployee)).id).toBe(nadeem);
    expect(await ledger()).toBe(before);
  });

  it("makes one person of a login and an employee, and never hands one login's sales to another", async () => {
    // Sara has sold as a login; her employee record is added and linked: she keeps her id, and takes its code and name.
    const record = (await saveEmployee(owner, null, employee({ code: "E-020", name: "Sara Malik", userId: logins.sara }))).id;
    expect(await rowOf(logins.sara)).toMatchObject({ code: "E-020", name: "Sara Malik", employee_id: record });
    await saveEmployee(owner, record, employee({ code: "E-021", name: "Sara M. Malik", userId: logins.sara }));
    expect(await rowOf(logins.sara)).toMatchObject({ code: "E-021", name: "Sara M. Malik" });
    await expect(renameSalesPerson(owner, logins.sara, { code: "S-1", name: "Sara" })).rejects.toThrow("Change their code and name there.");
    // The record was linked to the wrong login: Sara's sales stay Sara's.
    await saveEmployee(owner, record, employee({ code: "E-021", name: "Sara M. Malik", userId: logins.spare }));
    expect(await rowOf(logins.spare)).toMatchObject({ code: "E-021", employee_id: record });
    expect((await rowOf(logins.sara)).employee_id).toBeNull();
    expect((await rowOf(logins.sara)).code).toMatch(/^S-\d+$/);
    expect((await getEarned(spare)).people).toEqual([]);
    expect((await getEarned(sara)).people.map((p) => p.userId)).toEqual([logins.sara]);
    await saveEmployee(owner, record, employee({ code: "E-021", name: "Sara M. Malik", userId: logins.sara }));
    expect(await rowOf(logins.sara)).toMatchObject({ code: "E-021", employee_id: record });
    // Taking her login off the record leaves her one person, with her sales, her code and her login's view of them; putting it back changes nothing.
    await saveEmployee(clerk, record, employee({ code: "E-021", name: "Sara M. Malik" }));
    expect(await rowOf(logins.sara)).toMatchObject({ code: "E-021", employee_id: record });
    expect((await getEarned(sara)).people.map((p) => p.userId)).toEqual([logins.sara]);
    // A payroll administrator cannot put their own login on her record, and so take over her code and her sales; nor by the database.
    await expect(saveEmployee(clerk, record, employee({ code: "E-021", name: "Sara M. Malik", userId: logins.payroll_administrator }))).rejects.toThrow("Only the owner can change which login they have");
    expect(await codeOf(clerk, sql`update public.employees set user_id = ${clerk.userId}, updated_by = ${clerk.userId} where tenant_id = ${tenant} and id = ${record}`)).toBe("SE463");
    await saveEmployee(owner, record, employee({ code: "E-021", name: "Sara M. Malik", userId: logins.sara }));
    expect(await rowOf(logins.sara)).toMatchObject({ code: "E-021", employee_id: record });
    // Nor attach a record of their own making, already left, to someone who sells.
    const omars = await rowOf(logins.omar);
    await expect(saveEmployee(clerk, null, employee({ code: omars.code, name: omars.name, leftOn: "2026-08-01" }))).rejects.toThrow("add someone from the sales team to the employee list");
    expect((await listSalesPeople(owner)).find((p) => p.id === logins.omar)).toMatchObject({ offered: true });
    // Two people who both have sales of their own are not made one.
    await expect(saveEmployee(owner, nadeemEmployee, employee({ code: "E-012", name: "Nadeem Akhtar", userId: logins.omar }))).rejects.toThrow("cannot be made one person");
    // Somebody added here before there was an employee list is the same person when the code and the name agree, and two people when they do not.
    const early = await addSalesPerson(owner, { code: "E-030", name: "Hina Shah" });
    await expect(saveEmployee(owner, null, employee({ code: "E-030", name: "Kamran Ali" }))).rejects.toThrow("Someone else on the sales team already has this code.");
    const hina = (await saveEmployee(owner, null, employee({ code: "E-030", name: "Hina Shah" }))).id;
    expect((await personOf(hina)).id).toBe(early.id);
  });

  it("numbers whoever joins next even when a company's own codes run very high", async () => {
    const high = await addSalesPerson(owner, { code: "S-999999", name: "High Number" });
    const next = await addSalesPerson(owner, { code: "", name: "After High" });
    expect(next.code).toBe("S-1000000");
    expect((await addSalesPerson(owner, { code: "", name: "And Another" })).code).toBe("S-1000001");
    await renameSalesPerson(owner, high.id, { code: "HIGH", name: "High Number" });
  });

  it("stops offering someone who has left, and keeps their old sales", async () => {
    const quotation = await saveSalesDraft(manager, null, draft("quotation", "5", nadeem));
    await submitSalesDocument(manager, quotation.id);
    const order = await saveSalesDraft(manager, null, draft("order", "5", nadeem));
    await submitSalesDocument(manager, order.id);
    const waiting = await saveSalesDraft(manager, null, draft("order", "5", nadeem));
    await saveEmployee(owner, nadeemEmployee, employee({ code: "E-012", name: "Nadeem Akhtar", leftOn: "2026-11-30" }));
    expect((await listSalesPeople(manager)).find((p) => p.id === nadeem)).toMatchObject({ offered: false, hasLeft: true });
    await expect(saveSalesDraft(manager, null, draft("order", "5", nadeem))).rejects.toThrow("Salesperson: E-012 Nadeem Akhtar has left. Choose someone else.");
    await expect(submitSalesDocument(manager, waiting.id)).rejects.toThrow("has left");
    expect(await codeOf(manager, sql`update public.sales_documents set status = 'submitted', submitted_by = ${manager.userId}, updated_by = ${manager.userId} where id = ${waiting.id}`)).toBe("SE052");
    // What he sold before he left is invoiced as his, and he still earns on it.
    const { id: invoice } = await startInvoice(manager, order.id);
    const lines = (await getSalesDocument(manager, invoice))!.lines;
    await saveInvoiceDraft(manager, invoice, { date: "2026-11-03", lines: lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: "5" })) });
    await postInvoice(manager, invoice);
    expect((await getInvoiceCommission(owner, invoice))!.accruals.filter((a) => a.kind === "own").map((a) => `${a.userId} ${a.earned.toFixed()}`)).toEqual([`${nadeem} 25`]);
    // His quotation becomes an order with nobody on it, for whoever checks it to choose.
    const made = await orderFromQuotation(manager, quotation.id);
    expect((await getSalesDocument(manager, made.id))!.shares).toEqual([]);
  });

  it("keeps an old split as it was until one person is chosen", async () => {
    const shared = await saveSalesDraft(owner, null, { ...draft("order", "10", null), shares: [{ userId: logins.sara, percent: "70" }, { userId: logins.omar, percent: "30" }] });
    const again = { ...draft("order", "20", null), shares: undefined, keepShares: true };
    await saveSalesDraft(owner, shared.id, again);
    expect((await getSalesDocument(owner, shared.id))!.shares.map((s) => `${s.userId} ${s.percent.toFixed()}`).sort()).toEqual([`${logins.sara} 70`, `${logins.omar} 30`].sort());
    await saveSalesDraft(owner, shared.id, draft("order", "20", logins.omar));
    expect((await getSalesDocument(owner, shared.id))!.shares.map((s) => `${s.userId} ${s.percent.toFixed()}`)).toEqual([`${logins.omar} 100`]);
  });
});
