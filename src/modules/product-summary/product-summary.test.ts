import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { postCounterSale } from "@/modules/counter-sales/commands";
import { postCreditNote, saveCreditNoteDraft, startCreditNote } from "@/modules/credit-notes/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { postAdjustment, saveAdjustmentDraft } from "@/modules/inventory/commands";
import { addUnit, createItem, setItemArchived } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import type { Cell, ReportTable } from "@/modules/reports/rules";
import { postInvoice, saveInvoiceDraft, saveSalesDraft, startInvoice, submitSalesDocument } from "@/modules/sales/commands";
import { getSalesDocument } from "@/modules/sales/queries";
import { getSalesReport } from "@/modules/sales-reports/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { getProductSummary, listProductSales } from "./queries";
import { buyersTable, netOf, periodsTable, readListFilter, readProductFilter, totalSold } from "./rules";

// The product summary against a real database, through the app's own path: two sales of pens at
// the counter, bulk invoices in pens and in cartons of 24 (one in another branch, one naming the
// pen on two lines), and a return of each kind. Every total is set beside Sales by item for the
// same dates and the same reader. Skipped without the database URLs.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-product-summary-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const northAccountant = randomUUID();
const ownerB = randomUUID();
const mainBranch = randomUUID();
const northBranch = randomUUID();
const mainStore = randomUUID();
const northStore = randomUUID();
const ctx = (userId: string, role: TenantContext["role"], branchIds: string[] | null = null, tenantId = tenantA): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@product-summary.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], role)])) as Record<(typeof roles)[number], TenantContext>;
const north = ctx(northAccountant, "accountant", [northBranch]);
const other = ctx(ownerB, "owner", null, tenantB);
const DATES = { yearStart: "2026-07-01", today: "2026-12-15" };
const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };

let admin: AdminSql;
let pen: string;
let refill: string;
let ink: string;
let carton: string;
let khan: string;
let city: string;
let cash: string;

const text = (cell: Cell) => (cell === null ? "" : typeof cell === "string" ? cell : cell.toFixed(2));
const shown = (table: ReportTable) => table.rows.map((row) => row.cells.map(text).join(" | ").replace(/(SI|CN)-\d{4}-\d{5}/, "$1"));
const summary = async (who: TenantContext, raw: Record<string, string> = {}, limit?: number | null) => (await getProductSummary(who, readProductFilter({ item: pen, ...NOVEMBER, ...raw }, DATES)!, DATES.yearStart, limit))!;
const list = async (who: TenantContext, raw: Record<string, string> = {}) => (await listProductSales(who, readListFilter(raw), DATES)).rows.map((row) => `${row.code} ${row.today} ${row.month} ${row.year} ${row.unit}`);

/** The quantity and the amount Sales by item gives a product. */
async function salesByItem(who: TenantContext, code: string, raw: { from: string; to: string; branch?: string }): Promise<string> {
  const table = await getSalesReport(who, "sales-by-item", { from: raw.from, to: raw.to, branchId: raw.branch ?? null });
  const row = table.rows.find((candidate) => candidate.kind === "line" && candidate.cells[0] === code);
  return row ? `${row.cells[2]} for ${text(row.cells[3])}` : "0 pc for 0.00";
}

type Line = { itemId: string; quantity: string; unitId?: string; discountPercent?: string };
const line = ({ itemId, quantity, unitId = "", discountPercent = "" }: Line) => ({ itemId, quantity, unitId, unitPrice: "", discountPercent, description: "" });

/** A bulk order: ordered, invoiced and posted in one go. */
async function sell(date: string, customerId: string, warehouseId: string, lines: Line[], sellers: { userId: string; percent: string }[] = []): Promise<string> {
  const { id } = await saveSalesDraft(as.owner, null, { kind: "order", date, customerId, warehouseId, lines: lines.map(line), shares: sellers });
  await submitSalesDocument(as.owner, id);
  const { id: invoice } = await startInvoice(as.owner, id);
  const draft = (await getSalesDocument(as.owner, invoice))!;
  await saveInvoiceDraft(as.owner, invoice, { date, lines: draft.lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
  await postInvoice(as.owner, invoice);
  return invoice;
}

const atCounter = async (date: string, buyerName: string, quantity: string): Promise<string> =>
  (await postCounterSale(as.owner, { date, warehouseId: mainStore, buyerName, buyerPhone: "", lines: [line({ itemId: pen, quantity })], shares: [], method: "cash", accountId: cash })).invoiceId;

/** So many of an invoice's first line come back. */
async function takeBack(date: string, invoiceId: string, quantity: string): Promise<void> {
  const { id } = await startCreditNote(as.owner, invoiceId);
  const invoice = (await getSalesDocument(as.owner, invoiceId))!;
  await saveCreditNoteDraft(as.owner, id, { date, lines: [{ sourceLineId: invoice.lines[0].id, quantity, damaged: "" }] });
  await postCreditNote(as.owner, id);
}

describe.skipIf(!hasDb)("product summary", { timeout: 600_000 }, () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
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
    cash = (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = '1111'`)[0].id;
    const piece = (await addUnit(as.owner, { code: "pc", name: "Piece" })).id;
    carton = (await addUnit(as.owner, { code: "ctn", name: "Carton" })).id;
    pen = (await createItem(as.owner, { code: "PEN-1", name: "Ball pen", unit: piece, packUnit: carton, packSize: "24", defaultPrice: "20" })).id;
    refill = (await createItem(as.owner, { code: "RF-1", name: "Refill", unit: piece, defaultPrice: "5" })).id;
    ink = (await createItem(as.owner, { code: "INK-1", name: "Ink bottle", unit: piece, defaultPrice: "90" })).id;
    khan = (await createParty(as.owner, "customer", { name: "Khan Traders", code: "C-001" })).id;
    city = (await createParty(as.owner, "customer", { name: "City Stationers" })).id;
    for (const [store, codes] of [[mainStore, ["PEN-1", "RF-1"]], [northStore, ["PEN-1"]]] as const) {
      const { id } = await saveAdjustmentDraft(as.owner, "opening", null, { date: "2026-08-01", warehouseId: store, lines: codes.map((itemCode) => ({ itemCode, direction: "in", quantity: "200", unitCost: "3" })) });
      await postAdjustment(as.owner, id);
    }
    // 5 Nov: 3 pens at the counter (60); and Khan Traders, 2 cartons (48 pens, 960) with 10 refills, the salesperson's.
    const counter = await atCounter("2026-11-05", "Bilal Ahmed", "3");
    const bulk = await sell("2026-11-05", khan, mainStore, [{ itemId: pen, quantity: "2", unitId: carton }, { itemId: refill, quantity: "10" }], [{ userId: userIds.salesperson, percent: "100" }]);
    // 10 Nov: 2 more pens at the counter (40), the same name typed another way.
    await atCounter("2026-11-10", "bilal ahmed", "2");
    // 12 Nov, North branch: City Stationers, 10 pens less 10 percent (180).
    await sell("2026-11-12", city, northStore, [{ itemId: pen, quantity: "10", discountPercent: "10" }]);
    // 20 and 21 Nov: a carton comes back from Khan Traders (480), and a pen to the counter (20).
    await takeBack("2026-11-20", bulk, "1");
    await takeBack("2026-11-21", counter, "1");
    // 1 and 15 Dec: Khan Traders again, 5 pens; then 4 and 1 on two lines of one invoice.
    await sell("2026-12-01", khan, mainStore, [{ itemId: pen, quantity: "5" }]);
    await sell("2026-12-15", khan, mainStore, [{ itemId: pen, quantity: "4" }, { itemId: pen, quantity: "1", discountPercent: "50" }]);
    // An order that was never invoiced is not a sale.
    const { id } = await saveSalesDraft(as.owner, null, { kind: "order", date: "2026-11-06", customerId: khan, warehouseId: mainStore, lines: [line({ itemId: pen, quantity: "7" })], shares: [] });
    await submitSalesDocument(as.owner, id);
  }, 400_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("adds up each day: counter and bulk apart, cartons as pens, less what came back", async () => {
    expect(shown(periodsTable(await summary(as.owner), "page"))).toEqual([
      "21-11-2026 | 0 | 0 | 0 | 1 | -1 | -20.00",
      "20-11-2026 | 0 | 0 | 0 | 24 | -24 | -480.00",
      "12-11-2026 | 10 | 0 | 10 | 0 | 10 | 180.00",
      "10-11-2026 | 2 | 2 | 0 | 0 | 2 | 40.00",
      "05-11-2026 | 51 | 3 | 48 | 0 | 51 | 1020.00",
      "Total | 63 | 5 | 58 | 25 | 38 | 740.00",
    ]);
  });

  it("adds up each month and each fiscal year", async () => {
    const year = { from: "2026-07-01", to: "2026-12-31" };
    expect(shown(periodsTable(await summary(as.owner, { ...year, by: "monthly" }), "page"))).toEqual(["December 2026 | 10 | 0 | 10 | 0 | 10 | 190.00", "November 2026 | 63 | 5 | 58 | 25 | 38 | 740.00", "Total | 73 | 5 | 68 | 25 | 48 | 930.00"]);
    expect(shown(periodsTable(await summary(as.owner, { ...year, by: "yearly" }), "page"))[0]).toBe("2026-27 | 73 | 5 | 68 | 25 | 48 | 930.00");
  });

  it("agrees with Sales by item, whole and by branch, for every reader and every cut", async () => {
    const spans = [NOVEMBER, { from: "2026-11-05", to: "2026-11-05" }, { from: "2026-11-20", to: "2026-12-15" }, { from: "2026-07-01", to: "2026-12-31" }];
    for (const who of [as.owner, as.accountant, as.auditor, as.sales_manager, north]) {
      for (const span of spans) {
        for (const branch of [undefined, mainBranch, northBranch]) {
          const expected = await salesByItem(who, "PEN-1", { ...span, branch });
          for (const by of ["daily", "monthly", "yearly"]) {
            const found = await summary(who, { ...span, by, ...(branch ? { branch } : {}), view: by === "monthly" ? "customers" : "sales" });
            const total = totalSold(found.periods);
            const about = `${who.role} ${span.from} to ${span.to} ${branch ?? "whole"} ${by}`;
            expect(`${netOf(total)} pc for ${total.amount.toFixed(2)}`, about).toBe(expected);
            // The rows under "who bought it" add up to the same.
            const sum = (key: "quantity" | "amount") => found.buyers.rows.reduce((at, row) => at.plus(row[key]), new Decimal(0));
            expect(`${sum("quantity")} pc for ${sum("amount").toFixed(2)}`, `${about}, buyers`).toBe(expected);
          }
        }
      }
    }
  });

  it("names who bought each time, how, and who sold it", async () => {
    // By code and name: the login's own words before the @, as nobody here is on the employee list.
    const named = (role: "owner" | "salesperson") => `${role === "owner" ? "S-001 Owner" : "S-005 Salesperson"} ${userIds[role].slice(0, 4).replace(/[a-z]/, (letter, at: number) => (at === 0 ? letter.toUpperCase() : letter))}`;
    const found = await summary(as.owner);
    expect(shown(buyersTable(found, "page"))).toEqual([
      expect.stringMatching(/^21-11-2026 \| CN \| Bilal Ahmed \| Return \(counter sale\) \| -1 \| 20\.00 \| -20\.00 \| /),
      `20-11-2026 | CN | Khan Traders | Return (bulk order) | -24 | 20.00 | -480.00 | ${named("salesperson")}`,
      `12-11-2026 | SI | City Stationers | Bulk order | 10 | 18.00 | 180.00 | ${named("owner")}`,
      `10-11-2026 | SI | bilal ahmed | Counter sale | 2 | 20.00 | 40.00 | ${named("owner")}`,
      expect.stringMatching(/^05-11-2026 \| SI \| Khan Traders \| Bulk order \| 48 \| 20\.00 \| 960\.00 \| /),
      expect.stringMatching(/^05-11-2026 \| SI \| Bilal Ahmed \| Counter sale \| 3 \| 20\.00 \| 60\.00 \| /),
      "Total |  |  |  | 38 |  | 740.00 | ",
    ]);
    // An invoice with the pen on two lines is one sale.
    const december = await summary(as.owner, { from: "2026-12-15", to: "2026-12-15" });
    expect(shown(buyersTable(december, "page"))[0]).toContain("| 5 | 18.00 | 90.00 |");
  });

  it("adds the buyers up by customer, walk-in buyers by the name typed", async () => {
    const found = await summary(as.owner, { to: "2026-12-31", view: "customers" });
    expect(shown(buyersTable(found, "page"))).toEqual(["Khan Traders (C-001) | 3 | 34 | 670.00 | 15-12-2026", "City Stationers | 1 | 10 | 180.00 | 12-11-2026", "Bilal Ahmed (walk-in) | 2 | 4 | 80.00 | 10-11-2026", "Total | 6 | 48 | 930.00 | "]);
  });

  it("lists at most what is asked for, with the total of all of them", async () => {
    const found = await summary(as.owner, {}, 2);
    expect([found.buyers.rows.length, found.buyers.found]).toEqual([2, 6]);
    expect(shown(buyersTable(found, "page")).at(-1)).toBe("Total |  |  |  | 38 |  | 740.00 | ");
    const customers = await summary(as.owner, { view: "customers" }, 1);
    expect(shown(buyersTable(customers, "page")).at(-1)).toBe("Total | 4 | 38 | 740.00 | ");
    expect((await summary(as.owner, {}, null)).buyers.rows).toHaveLength(6);
  });

  it("lists every product with today, this month and this year, sorted as asked", async () => {
    expect(await list(as.owner)).toEqual(["PEN-1 5 10 48 pc", "RF-1 0 0 10 pc", "INK-1 0 0 0 pc"]);
    expect(await list(as.owner, { sort: "code" })).toEqual(["INK-1 0 0 0 pc", "PEN-1 5 10 48 pc", "RF-1 0 0 10 pc"]);
    expect(await list(as.owner, { sort: "year", order: "asc" })).toEqual(["INK-1 0 0 0 pc", "RF-1 0 0 10 pc", "PEN-1 5 10 48 pc"]);
    expect(await list(as.owner, { branch: northBranch })).toEqual(["PEN-1 0 0 10 pc", "INK-1 0 0 0 pc", "RF-1 0 0 0 pc"]);
    expect(await list(north)).toEqual(["PEN-1 0 0 10 pc", "INK-1 0 0 0 pc", "RF-1 0 0 0 pc"]);
    const { rows, more } = await listProductSales(as.owner, readListFilter({}), DATES, 1);
    expect([rows.length, more]).toEqual([1, true]);
    expect((await salesByItem(as.owner, "PEN-1", { from: DATES.yearStart, to: DATES.today })).startsWith("48 pc")).toBe(true);
    // An archived product stays while it has sales this year; one without goes.
    await setItemArchived(as.owner, refill, true);
    await setItemArchived(as.owner, ink, true);
    expect(await list(as.owner)).toEqual(["PEN-1 5 10 48 pc", "RF-1 0 0 10 pc"]);
  });

  it("keeps a member limited to a branch to that branch, and another company out", async () => {
    expect(shown(periodsTable(await summary(north), "page"))).toEqual(["12-11-2026 | 10 | 0 | 10 | 0 | 10 | 180.00", "Total | 10 | 0 | 10 | 0 | 10 | 180.00"]);
    expect(shown(periodsTable(await summary(north, { branch: mainBranch }), "page"))).toEqual(["Total | 0 | 0 | 0 | 0 | 0 | 0.00"]);
    expect(await getProductSummary(other, readProductFilter({ item: pen, ...NOVEMBER }, DATES)!, DATES.yearStart)).toBeNull();
    const direct = await withTenant(other.userId, tenantB, (tx) => tx.execute(sql`select * from app.product_sales(${pen}::uuid, '2026-07-01', '2026-12-31', null)`));
    expect(direct).toHaveLength(0);
  });

  it("refuses the roles that do not see the sales reports, in the app and in the database", async () => {
    for (const who of [as.salesperson, as.warehouse_manager]) {
      await expect(summary(who), who.role).rejects.toThrow("Only an owner, an accountant, an auditor or the sales manager can see the sales reports.");
      await expect(list(who), who.role).rejects.toThrow("Only an owner, an accountant, an auditor or the sales manager can see the sales reports.");
      for (const question of [sql`select * from app.product_sales(${pen}::uuid, '2026-07-01', '2026-12-31', null)`, sql`select * from app.product_sales_totals('2026-12-15', '2026-12-01', '2026-07-01', null)`]) {
        const code = await withTenant(who.userId, who.tenantId, (tx) => tx.execute(question)).then(() => "answered", (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code);
        expect(code, who.role).toBe("42501");
      }
    }
  });
});
