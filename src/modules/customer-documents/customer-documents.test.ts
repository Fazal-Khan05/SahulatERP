import { randomUUID } from "node:crypto";
import { inflateSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import type { ObjectStore } from "@/lib/storage";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { postCounterSale } from "@/modules/counter-sales/commands";
import { attachReceipt, recordDailyExpense } from "@/modules/daily-expenses/commands";
import { keepDeliveryReceipt, removeDeliveryReceipt } from "@/modules/delivery-receipts/commands";
import { getDeliveryReceipt, getReceiptPhoto } from "@/modules/delivery-receipts/queries";
import { postAdjustment, saveAdjustmentDraft } from "@/modules/inventory/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { createParty } from "@/modules/parties/commands";
import { saveEmployee } from "@/modules/payroll/commands";
import { postReceipt, saveReceiptDraft } from "@/modules/receipts/commands";
import { getCustomerStatement, getLedgerPeriods } from "@/modules/recovery/queries";
import { getPrintableDocument } from "@/modules/sales-print/queries";
import { postDelivery, postInvoice, saveDeliveryDraft, saveInvoiceDraft, saveSalesDraft, startDelivery, startInvoice, submitSalesDocument } from "@/modules/sales/commands";
import { getSalesDocument } from "@/modules/sales/queries";
import { MEMBER_ROLES, type TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { fullPdfFile, type DocumentsSession } from "./queries";
import { readFullPdfChoice } from "./rules";

// The signed delivery receipt and the one PDF for a customer, against a real database: who keeps,
// sees, replaces and removes a photo, what the database refuses to anyone writing SQL by hand and
// to the object store, and which parts each role's PDF has. Skipped without the database URLs.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-customer-documents-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager", "recovery_officer"] as const;
type Role = (typeof roles)[number];
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<Role, string>;
const [otherSeller, northAuditor, mainManager, ownerB, mainBranch, northBranch, mainStore] = Array.from({ length: 7 }, () => randomUUID());

const ctx = (userId: string, tenantId: string, role: TenantContext["role"], branchIds: string[] | null = null): DocumentsSession => ({
  userId,
  email: `${role}-${userId.slice(0, 4)}@documents.test`,
  tenantId,
  tenantName: "Test Traders",
  role,
  branchIds,
  branding: { productName: "SahulatERP", logoUrl: null } as DocumentsSession["branding"],
  modules: { collections: true },
});
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], tenantA, role)])) as Record<Role, DocumentsSession>;
const seller2 = ctx(otherSeller, tenantA, "salesperson");
const north = ctx(northAuditor, tenantA, "auditor", [northBranch]);
const main = ctx(mainManager, tenantA, "sales_manager", [mainBranch]);
const late = ctx(randomUUID(), tenantA, "salesperson");
const other = ctx(ownerB, tenantB, "owner");

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const PDF = new TextEncoder().encode("%PDF-1.4 not a photo");
const photo = (name = "signed.png") => ({ name, bytes: PNG });

const objects = new Map<string, Uint8Array>();
const store: ObjectStore = {
  put: async (key, bytes) => void objects.set(key, bytes),
  get: async (key) => {
    const bytes = objects.get(key);
    if (!bytes) throw new Error("store is down");
    return bytes;
  },
  signedDownloadUrl: async (key) => `memory://${key}`,
};

/** What the object store's policies answer for a stored file, asked with the signed-in user alone, as Supabase Storage asks. */
const fetchesObject = async (who: DocumentsSession, key: string) =>
  admin.begin(async (tx) => {
    await tx`select set_config('request.jwt.claim.sub', ${who.userId}, true)`;
    const [row] = await tx<{ ok: boolean }[]>`
      select (app.storage_role(split_part(${key}, '/', 1)) in ('owner', 'auditor') or app.storage_receipt_reader(${key}) or app.storage_delivery_reader(${key}))
        and not app.storage_receipt_out_of_reach(${key}) and not app.storage_delivery_out_of_reach(${key}) as ok`;
    return row.ok === true;
  });

let admin: AdminSql;
let khan: string;
let helmet: string;
let cash: string;
let note: string;
let billed: string;
let direct: string;
let draftNote: string;

async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const order = async (date: string, quantity: string) => {
  const { id } = await saveSalesDraft(as.salesperson, null, { kind: "order", date, customerId: khan, warehouseId: mainStore, lines: [{ itemId: helmet, quantity, unitId: "", unitPrice: "", discountPercent: "", description: "" }], shares: [] });
  await submitSalesDocument(as.salesperson, id);
  return id;
};
const invoiceOf = async (source: string, date: string) => {
  const { id } = await startInvoice(as.salesperson, source);
  const draft = (await getSalesDocument(as.salesperson, id))!;
  await saveInvoiceDraft(as.salesperson, id, { date, lines: draft.lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
  await postInvoice(as.salesperson, id);
  return id;
};
const receiptOf = async (who: DocumentsSession, id: string) => {
  const document = await getSalesDocument(who, id);
  return document ? getDeliveryReceipt(who, document) : null;
};

/** The words drawn in a PDF, and how many pages it has. */
function read(bytes: Uint8Array): { words: string; pages: number; pictures: number } {
  const raw = Buffer.from(bytes);
  const text = raw.toString("latin1");
  let words = "";
  for (const at of text.matchAll(/stream\r?\n/g)) {
    const start = at.index + at[0].length;
    try {
      const content = inflateSync(raw.subarray(start, text.indexOf("endstream", start))).toString("latin1");
      for (const [, part] of content.matchAll(/\[([^\]]*)\] TJ/g)) words += `${[...part.matchAll(/<([0-9a-f]+)>/g)].map(([, hex]) => Buffer.from(hex, "hex").toString("latin1")).join("")}\n`;
    } catch {
      // A picture or a font, not a page's content.
    }
  }
  return { words, pages: (text.match(/\/Type \/Page\b/g) ?? []).length, pictures: (text.match(/\/Subtype \/Image/g) ?? []).length };
}
const full = async (who: DocumentsSession, id: string, query = "", from: () => Promise<Pick<ObjectStore, "get">> = async () => store) => {
  const file = await fullPdfFile(who, from, id, readFullPdfChoice(new URLSearchParams(query), "2026-10-31"));
  return file ? { ...read(file.bytes), filename: file.filename } : null;
};

describe.skipIf(!hasDb)("documents for a customer", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${mainBranch}, ${tenantA}, 'Main', ${userIds.owner}), (${northBranch}, ${tenantA}, 'North', ${userIds.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values (${mainStore}, ${tenantA}, ${mainBranch}, 'Main store', ${userIds.owner})`;
    const member = (who: DocumentsSession) => ({ tenant_id: who.tenantId, user_id: who.userId, email: who.email, role: who.role, branch_ids: who.branchIds, created_by: userIds.owner });
    await admin`insert into public.memberships ${admin([...Object.values(as), seller2, north, main, late, other].map(member))}`;
    await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenantA}, false, 'trading', ${userIds.owner})`;
    await setBaseCurrency(as.owner, { code: "PKR", name: "Pakistani Rupee" });
    await seedAccounts(as.owner, "trading");
    await openFiscalYear(as.owner, { month: "7", year: "2026" });
    cash = (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = '1111'`)[0].id;
    const piece = (await addUnit(as.owner, { code: "pc", name: "Piece" })).id;
    helmet = (await createItem(as.owner, { code: "HL-1", name: "Helmet", unit: piece, defaultPrice: "1000" })).id;
    khan = (await createParty(as.owner, "customer", { name: "Khan Autos", code: "C-001", creditDays: "30" })).id;
    const { id: opening } = await saveAdjustmentDraft(as.owner, "opening", null, { date: "2026-08-01", warehouseId: mainStore, lines: [{ itemCode: "HL-1", direction: "in", quantity: "100", unitCost: "600" }] });
    await postAdjustment(as.owner, opening);
    const deliver = async (source: string, date: string, post: boolean) => {
      const { id } = await startDelivery(as.warehouse_manager, source);
      const draft = (await getSalesDocument(as.warehouse_manager, id))!;
      await saveDeliveryDraft(as.warehouse_manager, id, { date, lines: draft.lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
      if (post) await postDelivery(as.warehouse_manager, id);
      return id;
    };
    // 10,000 delivered and invoiced in August; 4,000 paid in September; 5,000 invoiced straight from an order in October.
    note = await deliver(await order("2026-08-10", "10"), "2026-08-10", true);
    billed = await invoiceOf(note, "2026-08-10");
    const { id: paid } = await saveReceiptDraft(as.recovery_officer, null, { date: "2026-09-20", customerId: khan, method: "cash", accountId: cash, amount: "4000", allocations: [{ kind: "invoice", id: billed, amount: "4000" }] });
    await postReceipt(as.recovery_officer, paid);
    direct = await invoiceOf(await order("2026-10-20", "5"), "2026-10-20");
    draftNote = await deliver(await order("2026-10-21", "1"), "2026-10-21", false);
  }, 300_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("makes the PDF before any receipt is uploaded: the invoice, then this month's ledger with the balance brought forward", async () => {
    const pdf = (await full(as.owner, direct))!;
    const number = (await getSalesDocument(as.owner, direct))!.number!;
    expect(pdf.filename).toBe(`${number}-full.pdf`);
    expect(pdf.pages).toBe(2);
    expect(pdf.words).toContain("Customer ledger");
    expect(pdf.words).toContain("01-10-2026");
    expect(pdf.words).not.toContain("Signed delivery receipt");
    // The ledger agrees with the statement, and the statement with the previous balance on the invoice.
    const { statement } = (await getCustomerStatement(as.owner, khan, { from: "2026-10-01", to: "2026-10-31" }))!;
    expect([statement.opening, statement.debits, statement.credits, statement.closing].map((d) => d.toFixed(2))).toEqual(["6000.00", "5000.00", "0.00", "11000.00"]);
    expect((await getPrintableDocument(as.owner, direct))!.previousBalance!.toFixed(2)).toBe("6000.00");
    for (const amount of ["6,000.00", "11,000.00"]) expect(pdf.words).toContain(amount);
  });

  it("leaves out what is not wanted, takes other dates, and refuses an empty PDF", async () => {
    const ledger = (await full(as.owner, direct, "part=ledger&from=2026-07-01&to=2026-10-31"))!;
    expect(ledger.pages).toBe(1);
    expect(ledger.words).toContain("4,000.00");
    expect((await full(as.owner, direct, "part=invoice"))!.words).not.toContain("Customer ledger");
    await expect(full(as.owner, direct, "part=receipt")).rejects.toThrow("Choose at least one part");
    await expect(full(as.owner, direct, "part=nothing")).rejects.toThrow("Choose at least one part");
  });

  it("gives today, this month and the company's own fiscal year", async () => {
    const periods = await getLedgerPeriods(as.recovery_officer, "2026-12-23");
    expect(periods).toEqual([
      { label: "Today", from: "2026-12-23", to: "2026-12-23" },
      { label: "This month", from: "2026-12-01", to: "2026-12-23" },
      { label: "This year", from: "2026-07-01", to: "2026-12-23" },
    ]);
    // A company with no fiscal year open yet: July.
    expect((await getLedgerPeriods(other, "2027-03-05"))[2].from).toBe("2026-07-01");
    // Before the first year that was opened: July too. On a year's first day: that day.
    expect((await getLedgerPeriods(as.owner, "2026-03-05"))[2].from).toBe("2025-07-01");
    expect((await getLedgerPeriods(as.owner, "2026-07-01"))[2].from).toBe("2026-07-01");
  });

  it("gives the ledger only to those who see a customer's whole balance", async () => {
    for (const who of [as.owner, as.accountant, as.auditor, as.sales_manager]) expect((await full(who, direct))!.words, who.role).toContain("Customer ledger");
    // The salesperson sees their own invoice; a manager of one branch sees its invoices: neither gets the ledger.
    for (const who of [as.salesperson, main]) {
      const pdf = (await full(who, direct))!;
      expect(pdf.words, who.role).not.toContain("Customer ledger");
      expect(pdf.words, who.role).not.toContain("6,000.00");
      expect(pdf.pages, who.role).toBe(1);
    }
    expect((await full({ ...as.owner, modules: { collections: false } }, direct))!.pages).toBe(1);
    // Nobody else reaches the invoice at all.
    expect(await full(seller2, direct)).toBeNull();
    expect(await full(north, direct)).toBeNull();
    expect(await full(other, direct)).toBeNull();
    await expect(full(as.recovery_officer, direct)).rejects.toThrow();
    // Only a posted invoice has one.
    expect(await full(as.owner, note)).toBeNull();
  });

  it("never puts a walk-in buyer's ledger beside an invoice: it is every counter sale's", async () => {
    const { invoiceId } = await postCounterSale(as.owner, { date: "2026-10-22", warehouseId: mainStore, buyerName: "Bilal Ahmed", buyerPhone: "", lines: [{ itemId: helmet, quantity: "1", unitId: "", unitPrice: "", discountPercent: "" }], shares: [], method: "cash", accountId: cash });
    const pdf = (await full(as.owner, invoiceId))!;
    expect(pdf.pages).toBe(1);
    expect(pdf.words).not.toContain("Customer ledger");
    await expect(full(as.owner, invoiceId, "part=ledger")).rejects.toThrow("Choose at least one part");
  });

  it("keeps a photo with the delivery note, shows it on its invoice, and puts it last in the PDF", async () => {
    const { id } = await keepDeliveryReceipt(as.warehouse_manager, store, note, photo());
    for (const document of [note, billed]) {
      const kept = (await receiptOf(as.salesperson, document))!;
      expect(kept.receipt?.id).toBe(id);
      expect(kept.keeper).toMatchObject({ id: note, kind: "delivery" });
      expect(kept.manages).toBe(true);
    }
    expect((await receiptOf(as.auditor, billed))!.manages).toBe(false);
    const pdf = (await full(as.owner, billed, "part=invoice&part=ledger&part=receipt&from=2026-08-01&to=2026-08-31"))!;
    expect(pdf.pages).toBe(3);
    expect(pdf.words.indexOf("Customer ledger")).toBeGreaterThan(0);
    expect(pdf.words.indexOf("Signed delivery receipt")).toBeGreaterThan(pdf.words.indexOf("Customer ledger"));
    expect(pdf.pictures).toBeGreaterThan(0);
    // The salesperson still gets the invoice and the receipt.
    expect((await full(as.salesperson, billed))!.pages).toBe(2);
    // A photo that is there and cannot be fetched stops the PDF; without it the PDF is made.
    const down = async () => ({ get: async () => Promise.reject(new Error("store is down")) });
    await expect(full(as.owner, billed, "", down)).rejects.toThrow("store is down");
    expect((await full(as.owner, billed, "part=invoice", down))!.pages).toBe(1);
  });

  it("keeps the photo with the invoice where the goods left on it", async () => {
    const { id } = await keepDeliveryReceipt(as.salesperson, store, direct, photo());
    expect((await receiptOf(as.owner, direct))!).toMatchObject({ keeper: { id: direct, kind: "invoice" }, receipt: { id } });
    // An invoice made from a delivery note keeps none of its own.
    await expect(keepDeliveryReceipt(as.owner, store, billed, photo())).rejects.toThrow("delivery note");
  });

  it("replaces and removes a photo, keeps the old rows, and writes each to the activity log", async () => {
    const first = (await receiptOf(as.owner, note))!.receipt!.id;
    const { id: second } = await keepDeliveryReceipt(as.sales_manager, store, note, photo("again.png"));
    expect((await receiptOf(as.owner, note))!.receipt!.id).toBe(second);
    expect(await getReceiptPhoto(as.owner, first)).toBeNull();
    // Someone still looking at the first cannot remove the second by mistake.
    await expect(removeDeliveryReceipt(as.accountant, note, first)).rejects.toThrow("replaced or removed");
    await removeDeliveryReceipt(as.accountant, note, second);
    expect((await receiptOf(as.owner, note))!.receipt).toBeNull();
    expect(await getReceiptPhoto(as.owner, second)).toBeNull();
    const rows = await admin<{ removed: boolean }[]>`select removed_at is not null as removed from public.delivery_receipts where document_id = ${note}`;
    expect(rows.map((r) => r.removed)).toEqual([true, true]);
    const log = await admin<{ action: string; actor_role: string }[]>`select action, actor_role from public.audit_log where tenant_id = ${tenantA} and entity_id = ${note} and action like 'delivery_receipt.%' order by at`;
    expect(log.map((r) => `${r.action} ${r.actor_role}`)).toEqual(["delivery_receipt.attach warehouse_manager", "delivery_receipt.replace sales_manager", "delivery_receipt.remove accountant"]);
  });

  it("refuses a PDF, a draft, another's delivery and a role that does not manage deliveries, before anything is sent", async () => {
    const before = objects.size;
    await expect(keepDeliveryReceipt(as.owner, store, note, { name: "r.pdf", bytes: PDF })).rejects.toThrow("A PDF is not taken here.");
    await expect(keepDeliveryReceipt(as.owner, store, note, { name: "r.jpg", bytes: new Uint8Array() })).rejects.toThrow("Choose the photo");
    await expect(keepDeliveryReceipt(as.owner, store, draftNote, photo())).rejects.toThrow("Only a posted delivery");
    for (const who of [seller2, other]) await expect(keepDeliveryReceipt(who, store, note, photo()), who.role).rejects.toThrow("not in this company");
    await expect(keepDeliveryReceipt(as.warehouse_manager, store, direct, photo())).rejects.toThrow("not in this company");
    for (const who of [as.auditor, as.recovery_officer]) await expect(keepDeliveryReceipt(who, store, note, photo()), who.role).rejects.toThrow("does not manage deliveries");
    expect(objects.size).toBe(before);
  });

  it("holds in the database for anyone writing SQL by hand", async () => {
    const { id } = await keepDeliveryReceipt(as.warehouse_manager, store, note, photo());
    const [row] = await admin<{ file_id: string }[]>`select file_id from public.delivery_receipts where id = ${id}`;
    // No writing around the functions, no look-alike audit row, and no un-storing the file.
    expect(await codeOf(as.owner, sql`insert into public.delivery_receipts (tenant_id, document_id, file_id, created_by) values (${tenantA}, ${note}, ${row.file_id}, ${userIds.owner})`)).toBe("42501");
    expect(await codeOf(as.owner, sql`update public.delivery_receipts set removed_at = null`)).toBe("42501");
    expect(await codeOf(as.owner, sql`delete from public.delivery_receipts`)).toBe("42501");
    expect(await codeOf(as.owner, sql`insert into public.audit_log (tenant_id, actor_user_id, actor_role, action, entity, entity_id) values (${tenantA}, ${userIds.owner}, 'owner', 'delivery_receipt.remove', 'sales_document', ${note})`)).toBeTruthy();
    expect(await codeOf(as.warehouse_manager, sql`update public.files set status = 'pending', stored_at = null where id = ${row.file_id}`)).toBe("SE500");
    // The functions ask again who is calling, and for what.
    expect(await codeOf(as.auditor, sql`select app.remove_delivery_receipt(${note}, ${id})`)).toBe("42501");
    expect(await codeOf(seller2, sql`select app.remove_delivery_receipt(${note}, ${id})`)).toBe("SE495");
    expect(await codeOf(other, sql`select app.remove_delivery_receipt(${note}, ${id})`)).toBe("SE495");
    expect(await codeOf(as.owner, sql`select app.attach_delivery_receipt(${note}, ${row.file_id})`)).toBe("SE498");
    expect(await codeOf(as.owner, sql`select app.attach_delivery_receipt(${draftNote}, ${row.file_id})`)).toBe("SE496");
    expect(await codeOf(as.owner, sql`select app.attach_delivery_receipt(${billed}, ${row.file_id})`)).toBe("SE497");
    expect(await codeOf(as.owner, sql`select app.delivery_to_receipt(${note})`)).toBe("42501");
    // The roles this opened the files table to store a photo there and nothing else.
    const fileId = randomUUID();
    const asked = (type: string) => sql`insert into public.files (id, tenant_id, storage_key, name, content_type, size_bytes, created_by) values (${fileId}, ${tenantA}, ${`${tenantA}/${fileId}`}, 'x', ${type}, 10, ${userIds.salesperson})`;
    expect(await codeOf(as.salesperson, asked("application/pdf"))).toBe("42501");
    expect(await codeOf(as.recovery_officer, asked("image/png"))).toBe("42501");
  });

  it("shows the file and its bytes to whoever sees the delivery, and to nobody else", async () => {
    const id = (await receiptOf(as.owner, note))!.receipt!.id;
    const { storageKey } = (await getReceiptPhoto(as.owner, id))!;
    const sees = async (who: DocumentsSession) => (await getReceiptPhoto(who, id)) !== null;
    const filed = async (who: DocumentsSession) => (await withTenant(who.userId, who.tenantId, (tx) => tx.execute(sql`select 1 from public.files where storage_key = ${storageKey}`))).length === 1;
    const fetches = (who: DocumentsSession, key = storageKey) => fetchesObject(who, key);
    for (const who of [as.owner, as.accountant, as.auditor, as.sales_manager, as.salesperson, as.warehouse_manager, main]) expect([await sees(who), await filed(who), await fetches(who)], `${who.role} ${who.branchIds}`).toEqual([true, true, true]);
    for (const who of [as.recovery_officer, seller2, north, other]) expect([await sees(who), await filed(who), await fetches(who)], `${who.role} ${who.branchIds}`).toEqual([false, false, false]);
    // The warehouse, which sees no invoices, does not see a photo kept with one.
    const onInvoice = (await receiptOf(as.owner, direct))!.receipt!.id;
    const direct_ = (await getReceiptPhoto(as.owner, onInvoice))!.storageKey;
    expect([await getReceiptPhoto(as.warehouse_manager, onInvoice), await fetches(as.warehouse_manager, direct_), await fetches(as.salesperson, direct_)]).toEqual([null, false, true]);
    // Once removed, only the owner and the auditor can still fetch it: not even whoever stored it.
    const { id: byAccountant } = await keepDeliveryReceipt(as.accountant, store, direct, photo());
    const theirs = (await getReceiptPhoto(as.accountant, byAccountant))!.storageKey;
    expect(await fetches(as.accountant, theirs)).toBe(true);
    await removeDeliveryReceipt(as.accountant, direct, byAccountant);
    expect([await fetches(as.accountant, theirs), await fetches(as.owner, theirs)]).toEqual([false, true]);
    expect((await withTenant(userIds.accountant, tenantA, (tx) => tx.execute(sql`select 1 from public.files where storage_key = ${theirs}`))).length).toBe(0);
    await removeDeliveryReceipt(as.warehouse_manager, note, id);
    expect([await fetches(as.owner), await fetches(as.auditor), await fetches(as.warehouse_manager), await fetches(as.salesperson), await fetches(north)]).toEqual([true, true, false, false, false]);
  });

  it("lets the object store take a photo only while its own row waits for it", async () => {
    const id = randomUUID();
    const key = `${tenantA}/${id}`;
    await withTenant(userIds.warehouse_manager, tenantA, (tx) => tx.execute(sql`insert into public.files (id, tenant_id, storage_key, name, content_type, size_bytes, created_by) values (${id}, ${tenantA}, ${key}, 'x.png', 'image/png', 10, ${userIds.warehouse_manager})`));
    const writes = async (who: DocumentsSession) =>
      admin.begin(async (tx) => {
        await tx`select set_config('request.jwt.claim.sub', ${who.userId}, true)`;
        return (await tx<{ ok: boolean }[]>`select app.storage_delivery_writer(${key}) as ok`)[0].ok;
      });
    expect([await writes(as.warehouse_manager), await writes(as.salesperson), await writes(other)]).toEqual([true, false, false]);
    await admin`update public.files set status = 'stored', stored_at = now() where id = ${id}`;
    expect(await writes(as.warehouse_manager)).toBe(false);
  });

  it("does not take one paper for two things: an expense's receipt is not a delivery's", async () => {
    const [rent] = await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and type = 'expense' and not is_group and control_type is null and archived_at is null order by code limit 1`;
    const spent = await recordDailyExpense(as.owner, { date: "2026-10-22", whatForId: rent.id, amount: "100", paidFromId: cash });
    await attachReceipt(as.owner, store, spent.id, photo());
    const [used] = await admin<{ file_id: string }[]>`select file_id from public.expense_receipts where tenant_id = ${tenantA}`;
    expect(await codeOf(as.owner, sql`select app.attach_delivery_receipt(${note}, ${used.file_id})`)).toBe("SE498");
    expect(await codeOf(as.owner, sql`select app.attach_delivery_receipt(${note}, ${randomUUID()})`)).toBe("SE498");
  });

  it("follows someone who sold before they had a login: once they sign in, the photo of that delivery is theirs to see, add and replace", async () => {
    const person = { code: "E-012", name: "Nadeem Akhtar", province: "punjab", payBasis: "monthly", joinedOn: "2026-07-01", leftOn: "", userId: "", branchId: "" };
    const { id: employeeId } = await saveEmployee(as.owner, null, person);
    const [{ id: nadeem }] = await admin<{ id: string }[]>`select id from public.sales_people where tenant_id = ${tenantA} and employee_id = ${employeeId}`;
    expect(nadeem).not.toBe(late.userId);
    // The owner writes the sale and credits him; the warehouse delivers it and photographs the paper.
    const { id: sold } = await saveSalesDraft(as.owner, null, { kind: "order", date: "2026-10-23", customerId: khan, warehouseId: mainStore, lines: [{ itemId: helmet, quantity: "2", unitId: "", unitPrice: "", discountPercent: "", description: "" }], shares: [{ userId: nadeem, percent: "100" }] });
    await submitSalesDocument(as.owner, sold);
    const { id: his } = await startDelivery(as.warehouse_manager, sold);
    const draft = (await getSalesDocument(as.warehouse_manager, his))!;
    await saveDeliveryDraft(as.warehouse_manager, his, { date: "2026-10-23", lines: draft.lines.map((l) => ({ sourceLineId: l.sourceLineId, quantity: l.quantity.toFixed() })) });
    await postDelivery(as.warehouse_manager, his);
    const { id: first } = await keepDeliveryReceipt(as.warehouse_manager, store, his, photo());
    const { storageKey } = (await getReceiptPhoto(as.owner, first))!;
    const sees = async (who: DocumentsSession, receipt = first, key = storageKey) => [(await getSalesDocument(who, his)) !== null, (await getReceiptPhoto(who, receipt)) !== null, await fetchesObject(who, key)];

    // Before the login is his, it sees nothing of the sale.
    expect(await sees(late)).toEqual([false, false, false]);
    await saveEmployee(as.owner, employeeId, { ...person, userId: late.userId });
    expect(await sees(late)).toEqual([true, true, true]);
    // He replaces it, removes it and adds one again.
    const { id: second } = await keepDeliveryReceipt(late, store, his, photo("mine.png"));
    expect((await receiptOf(late, his))!.receipt!.id).toBe(second);
    await removeDeliveryReceipt(late, his, second);
    const { id: third } = await keepDeliveryReceipt(late, store, his, photo("again.png"));
    const theirs = (await getReceiptPhoto(late, third))!.storageKey;
    expect(await sees(late, third, theirs)).toEqual([true, true, true]);
    // Another salesperson has none of it.
    for (const who of [as.salesperson, seller2]) {
      expect(await sees(who, third, theirs)).toEqual([false, false, false]);
      await expect(keepDeliveryReceipt(who, store, his, photo())).rejects.toThrow("not in this company");
      expect(await codeOf(who, sql`select app.remove_delivery_receipt(${his}, ${third})`)).toBe("SE495");
    }
  });

  it("sees a delivery exactly where sales_documents_select shows its document, for every role", async () => {
    // Everyone there is, a member for each role left over, and one salesperson and one storekeeper limited to a branch.
    const limited = [ctx(randomUUID(), tenantA, "salesperson", [northBranch]), ctx(randomUUID(), tenantA, "warehouse_manager", [northBranch]), ctx(randomUUID(), tenantA, "warehouse_manager", [mainBranch])];
    const rest = MEMBER_ROLES.filter((role) => !(roles as readonly string[]).includes(role)).map((role) => ctx(randomUUID(), tenantA, role));
    await admin`insert into public.memberships ${admin([...limited, ...rest].map((who) => ({ tenant_id: tenantA, user_id: who.userId, email: who.email, role: who.role, branch_ids: who.branchIds, created_by: userIds.owner })))}`;
    const everyone = [...Object.values(as), seller2, north, main, late, ...limited, ...rest];
    expect(new Set(everyone.map((who) => who.role))).toEqual(new Set(MEMBER_ROLES));
    // The sale of the login's own earlier self is among them.
    expect((await admin`select 1 from public.sales_people where tenant_id = ${tenantA} and id = ${late.userId} and same_as is not null`).length).toBe(1);
    const counts: Record<string, number> = {};
    for (const who of everyone) {
      const name = `${who.role} ${who.branchIds ?? "every branch"} ${who.userId}`;
      const { shown, people } = await withTenant(who.userId, tenantA, async (tx) => ({
        shown: (await tx.execute<{ id: string }>(sql`select id from public.sales_documents where kind in ('delivery', 'invoice') order by id`)).map((r) => r.id),
        people: (await tx.execute<{ people: string[] }>(sql`select app.my_sales_people() as people`))[0].people,
      }));
      const asked = await admin<{ id: string }[]>`
        select d.id from public.sales_documents d join public.memberships m on m.tenant_id = d.tenant_id and m.user_id = ${who.userId}
        where d.tenant_id = ${tenantA} and app.sees_delivery(m.role, m.branch_ids, m.user_id, app.member_sales_people(m.tenant_id, m.user_id), d.kind::text, d.branch_id, d.created_by, d.salesperson_id) order by d.id`;
      expect(asked.map((r) => r.id), name).toEqual(shown);
      // Who the object store takes them to be is who the app does.
      expect((await admin<{ people: string[] }[]>`select app.member_sales_people(${tenantA}, ${who.userId}) as people`)[0].people, name).toEqual(people);
      counts[who.userId] = shown.length;
    }
    // Not by everyone seeing everything, or nothing.
    expect(counts[late.userId]).toBe(1);
    expect(counts[userIds.salesperson]).toBeGreaterThan(1);
    expect(counts[userIds.owner]).toBeGreaterThan(counts[userIds.salesperson]);
    expect(counts[userIds.warehouse_manager]).toBeLessThan(counts[userIds.owner]);
    expect([counts[otherSeller], counts[northAuditor]]).toEqual([0, 0]);
  });
});
