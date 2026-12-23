import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { postCounterSale } from "@/modules/counter-sales/commands";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import { postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import { getCustomerStatement } from "@/modules/recovery/queries";
import { getSalesPdfProps } from "@/modules/sales-print/document";
import { getPrintableDocument } from "@/modules/sales-print/queries";
import { postInvoice, saveInvoiceDraft, saveSalesDraft, startInvoice, submitSalesDocument } from "@/modules/sales/commands";
import { getSalesDocument } from "@/modules/sales/queries";
import { updateBranding } from "@/modules/tenant/commands";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { seedStock } from "../../../tests/support/stock";
import { updatePrintSettings } from "./commands";
import { getHeaderPicture, getLetterhead, getPrintSettings } from "./queries";
import { DEFAULT_PRINT_SETTINGS } from "./rules";
import { printSettings } from "./schema";

// What a company prints on its documents, against a real database and through the app's own path:
// who may change it, who sees it, and what the customer owed before an invoice, which has to be
// the figure their statement shows. Skipped without the database URLs.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-letterhead-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const ownerB = randomUUID();
const branchManager = randomUUID();
const branch = randomUUID();
const warehouse = randomUUID();
const ctx = (userId: string, tenantId: string, role: TenantContext["role"], branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role.replace("_", ".")}@letterhead.test`, tenantId, tenantName: "Test Traders", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<(typeof roles)[number], TenantContext>;
const other = ctx(ownerB, tenantB, "owner");
const oneBranch = ctx(branchManager, tenantA, "sales_manager", [branch]);
const session = (who: TenantContext) => ({ ...who, branding: { productName: "SahulatERP", logoUrl: null } });

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const FORM = { address: "Shop 4, Main Market", phones: "0300 0000000", email: "", website: "", licenceNumber: "", bankDetails: "Sample Bank", terms: "", signatures: [{ name: "Asif", label: "Approved" }], template: "classic", accent: "", logoAccent: "", showPreviousBalance: true };

let admin: AdminSql;
let pad: string;
let khan: string;
let cash: string;

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}

/** A posted invoice of so many pads at 100 each. */
async function invoice(date: string, quantity: string, discountPercent = ""): Promise<string> {
  const { id: order } = await saveSalesDraft(as.owner, null, { kind: "order", date, customerId: khan, warehouseId: warehouse, lines: [{ itemId: pad, quantity, unitId: "", unitPrice: "", discountPercent, description: "" }], shares: [{ userId: userIds.salesperson, percent: "100" }] });
  await submitSalesDocument(as.owner, order);
  const { id } = await startInvoice(as.owner, order);
  const draft = (await getSalesDocument(as.owner, id))!;
  await saveInvoiceDraft(as.owner, id, { date, lines: draft.lines.map((line) => ({ sourceLineId: line.sourceLineId, quantity: line.quantity.toFixed() })) });
  await postInvoice(as.owner, id);
  return id;
}
async function receive(date: string, amount: string): Promise<void> {
  const { id } = await saveReceiptDraft(as.owner, null, { customerId: khan, date, method: "cash", accountId: cash, amount, allocations: [] });
  await postReceipt(as.owner, id);
}
const previous = async (id: string, who: TenantContext = as.owner) => (await getPrintableDocument(who, id))?.previousBalance?.toFixed(2) ?? null;

describe.skipIf(!hasDb)("what a company prints on its documents", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${branch}, ${tenantA}, 'Main', ${userIds.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${warehouse}, ${tenantA}, ${branch}, 'Main store', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: branchManager, email: "branch@letterhead.test", role: "sales_manager", branch_ids: [branch], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: other.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, ntn, accounts_template, completed_by) values (${tenantA}, false, '7654321', 'trading', ${userIds.owner})`;
    await setBaseCurrency(as.owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(as.owner, "trading");
    await openFiscalYear(as.owner, { month: "7", year: "2026" });
    const piece = (await addUnit(as.owner, { code: "pc", name: "Piece" })).id;
    pad = (await createItem(as.owner, { code: "BP-100", name: "Brake pad", unit: piece, defaultPrice: "100" })).id;
    khan = (await createParty(as.owner, "customer", { name: "Khan Autos", code: "C-001", contactName: "Imran", phone: "0300 1111111", creditDays: "30" })).id;
    await seedStock(admin, { tenantId: tenantA, itemId: pad, warehouseId: warehouse, quantity: "500", value: "20000", userId: userIds.owner });
    [{ id: cash }] = await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and control_type = 'cash' and not is_group order by code limit 1`;
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("prints as before until an owner saves something: Modern, with the tax number from the setup", async () => {
    expect(await getPrintSettings(as.owner)).toEqual(DEFAULT_PRINT_SETTINGS);
    const { letterhead } = await getLetterhead(session(as.salesperson));
    expect(letterhead).toMatchObject({ companyName: "Test Traders", ntn: "7654321", strn: null, template: "modern", address: null });
  });

  it("lets only an owner save the details, keeps an audit row, and shows them to every member of that company alone", async () => {
    for (const role of ["accountant", "auditor", "salesperson"] as const) await expect(updatePrintSettings(as[role], FORM), role).rejects.toThrow("Only an owner can change these settings.");
    await updatePrintSettings(as.owner, { ...FORM, picture: PNG });
    await updatePrintSettings(as.owner, { ...FORM, phones: "0300 2222222", accent: "#C81E1E" });
    const seen = await getPrintSettings(as.warehouse_manager);
    expect(seen).toMatchObject({ address: "Shop 4, Main Market", phones: "0300 2222222", email: null, template: "classic", accent: "#c81e1e", signatures: [{ name: "Asif", label: "Approved" }] });
    // The second save left the picture alone.
    expect(seen.pictureUrl).toContain(`/branding/picture?t=${tenantA}&v=`);
    expect((await getHeaderPicture(userIds.salesperson, tenantA))?.contentType).toBe("image/png");
    // Another company sees neither.
    expect(await getPrintSettings(other)).toEqual(DEFAULT_PRINT_SETTINGS);
    expect(await getHeaderPicture(ownerB, tenantA)).toBeNull();
    expect(await getPrintSettings({ userId: ownerB, tenantId: tenantA })).toEqual(DEFAULT_PRINT_SETTINGS);

    const rows = await admin<{ before: { phones: string; picture: boolean } | null; after: { phones: string; picture: boolean } }[]>`select before, after from public.audit_log where tenant_id = ${tenantA} and action = 'print_settings.update' order by at`;
    expect(rows.map((row) => [row.before?.phones, row.after.phones, row.after.picture])).toEqual([[undefined, "0300 0000000", true], ["0300 0000000", "0300 2222222", true]]);
  });

  it("refuses a picture a PDF cannot draw, and a write by anyone but the owner in the database itself", async () => {
    await expect(updatePrintSettings(as.owner, { ...FORM, picture: WEBP })).rejects.toThrow("Use a PNG or JPEG for the second picture.");
    await expect(updatePrintSettings(as.owner, { ...FORM, picture: new Uint8Array(256 * 1024 + 1) })).rejects.toThrow("The second picture must be 256 KB or smaller.");
    const row = (userId: string, tenantId: string) => ({ tenantId, phones: "Hijacked", createdBy: userId, updatedBy: userId });
    expect(await codeOf(() => withTenant(userIds.accountant, tenantA, (tx) => tx.insert(printSettings).values(row(userIds.accountant, tenantA))))).toBe("42501");
    expect(await codeOf(() => withTenant(ownerB, tenantB, (tx) => tx.insert(printSettings).values(row(ownerB, tenantA))))).toBe("42501");
    expect(await codeOf(() => withTenant(userIds.owner, tenantA, (tx) => tx.delete(printSettings)))).toBe("42501");
    await withTenant(userIds.accountant, tenantA, (tx) => tx.update(printSettings).set({ phones: "Hijacked", updatedBy: userIds.accountant }));
    expect((await getPrintSettings(as.owner)).phones).toBe("0300 2222222");
  });

  it("keeps the colour found in a new logo beside the owner's own, and forgets it with the logo", async () => {
    await updateBranding(as.owner, { productName: "SahulatERP", logo: PNG, logoAccent: "#123456" });
    expect(await getPrintSettings(as.owner)).toMatchObject({ accent: "#c81e1e", logoAccent: "#123456", template: "classic" });
    await updateBranding(as.owner, { productName: "SahulatERP" });
    expect((await getPrintSettings(as.owner)).logoAccent).toBe("#123456");
    // Neither does the printing form, though it was opened before the logo was uploaded.
    await updatePrintSettings(as.owner, { ...FORM, accent: "#c81e1e", logoAccent: "" });
    expect((await getPrintSettings(as.owner)).logoAccent).toBe("#123456");
    await updateBranding(as.owner, { productName: "SahulatERP", logo: null });
    expect((await getPrintSettings(as.owner)).logoAccent).toBeNull();
  });

  it("gives what the customer owed just before each invoice, as the books and their statement have it", async () => {
    const first = await invoice("2026-11-10", "10"); // 1,000
    await receive("2026-11-11", "400");
    const second = await invoice("2026-11-12", "5"); // 500
    const third = await invoice("2026-11-12", "2"); // 200, the same day, after it
    await receive("2026-11-12", "2000"); // the same day, after both: 700 ahead
    const fourth = await invoice("2026-11-15", "1"); // 100

    expect([await previous(first), await previous(second), await previous(third), await previous(fourth)]).toEqual(["0.00", "600.00", "1100.00", "-700.00"]);
    // The last one's total balance is what the statement closes at.
    const statement = (await getCustomerStatement(as.owner, khan, { from: "2026-11-01", to: "2026-11-15" }))!;
    expect(statement.statement.closing.toFixed(2)).toBe("-600.00");
    const { view } = (await getSalesPdfProps(session(as.owner), fourth))!;
    expect(view.balance).toEqual({ previous: "700.00 CR", total: "600.00 CR" });
    expect(view).toMatchObject({ contacts: ["0300 1111111"], salesperson: "S-005 Salesperson", bankDetails: "Sample Bank" });
    expect(view.facts).toEqual([["Date", "15-11-2026"], ["Payment term", "30 days"], ["Due", "15-12-2026"], ["Customer code", "C-001"], ["Sales order", "SO-2627-00004"]]);

    // An invoice that comes to nothing still says what is owed.
    const free = await invoice("2026-11-15", "1", "100");
    expect(await previous(free)).toBe("-600.00");

    // An earlier date counts, whenever it was written.
    await receive("2026-11-14", "50");
    expect(await previous(fourth)).toBe("-750.00");

    // Whoever may see what customers owe, over the whole company; nobody else.
    for (const who of [as.accountant, as.auditor, as.sales_manager]) expect(await previous(fourth, who), who.role).toBe("-750.00");
    const bySeller = (await getPrintableDocument(as.salesperson, fourth))!;
    expect(bySeller.previousBalance).toBeNull();
    expect(bySeller.document.totals.total.toFixed(2)).toBe("100.00");
    expect((await getPrintableDocument(oneBranch, fourth))!.previousBalance).toBeNull();

    // Not on an order, nor on an invoice still a draft, nor once it is switched off.
    const order = (await getSalesDocument(as.owner, fourth))!.source!.id;
    expect(await previous(order)).toBeNull();
    const { id: another } = await saveSalesDraft(as.owner, null, { kind: "order", date: "2026-11-16", customerId: khan, warehouseId: warehouse, lines: [{ itemId: pad, quantity: "1", unitId: "", unitPrice: "", discountPercent: "", description: "" }], shares: [{ userId: userIds.salesperson, percent: "100" }] });
    await submitSalesDocument(as.owner, another);
    expect(await previous((await startInvoice(as.owner, another)).id)).toBeNull();
    await updatePrintSettings(as.owner, { ...FORM, showPreviousBalance: false });
    expect(await previous(third)).toBeNull();
    await updatePrintSettings(as.owner, FORM);
    expect(await previous(third)).toBe("1100.00");
    // Seven invoices, each several trips to the database: over two minutes on the hosted one.
  }, 300_000);

  it("leaves the balance out for a walk-in buyer", async () => {
    const sale = await postCounterSale(as.owner, { clientKey: randomUUID(), date: "2026-11-16", buyerName: "Walk-in", buyerPhone: "", warehouseId: warehouse, accountId: cash, method: "cash", lines: [{ itemId: pad, quantity: "1", unitId: "", unitPrice: "", discountPercent: "", description: "" }] } as unknown as Parameters<typeof postCounterSale>[1]);
    const [{ id }] = await admin<{ id: string }[]>`select id from public.sales_documents where tenant_id = ${tenantA} and kind = 'invoice' order by created_at desc limit 1`;
    expect(sale).toBeTruthy();
    expect((await getPrintableDocument(as.owner, id))!.previousBalance).toBeNull();
  });

  it("prints nothing in an invoice's place for a member who may not see it", async () => {
    const [{ id }] = await admin<{ id: string }[]>`select id from public.sales_documents where tenant_id = ${tenantA} and kind = 'invoice' order by created_at limit 1`;
    expect(await getSalesPdfProps(session(as.warehouse_manager), id)).toBeNull();
    expect(await getSalesPdfProps(session(other), id)).toBeNull();
  });
});
