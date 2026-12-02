import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { setBaseCurrency } from "@/modules/currencies/commands";
import { postAdjustment, saveAdjustmentDraft } from "@/modules/inventory/commands";
import { addUnit, createItem } from "@/modules/items/commands";
import { seedAccounts } from "@/modules/ledger/commands";
import { openFiscalYear } from "@/modules/numbering/commands";
import { getTrialBalance } from "@/modules/reports/queries";
import type { ReportTable } from "@/modules/reports/rules";
import { getStockReport } from "@/modules/stock-reports/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { receiveBranchTransfer, sendBranchTransfer } from "./commands";
import { getBranchTransfer, listBranchTransfers, listPlaces } from "./queries";

// Stock sent from one branch to another against a real database, through the app's own path
// (app_runtime, withTenant, row-level security): the goods leave at their cost and arrive at the
// same, each step's journal is in its own branch, and stock valuation, stock movement and the
// trial balance agree branch by branch before, during and after. Then everything refused: roles,
// branches, the same branch, too much, twice, the wrong day, another company, and posting to the
// account between branches by any other way. Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-branch-transfer-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "warehouse_manager", "salesperson"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const karachi = randomUUID();
const lahore = randomUUID();
const karachiStore = randomUUID();
const karachiShop = randomUUID();
const lahoreStore = randomUUID();
const ctx = (userId: string, role: TenantContext["role"], branchIds: string[] | null = null, tenantId = tenantA): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@bt.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], role)])) as Record<(typeof roles)[number], TenantContext>;
const keeperK = ctx(randomUUID(), "warehouse_manager", [karachi]);
const keeperL = ctx(randomUUID(), "warehouse_manager", [lahore]);
const accountantL = ctx(randomUUID(), "accountant", [lahore]);
const ownerB = ctx(randomUUID(), "owner", null, tenantB);
const SENT = "2026-11-20";
const ARRIVED = "2026-11-23";

let admin: AdminSql;

async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const held = async (code: string, warehouseId: string) => {
  const [row] = await admin`
    select b.quantity::text, b.value::text from public.stock_balances b join public.items i on i.id = b.item_id
    where b.tenant_id = ${tenantA} and i.code = ${code} and b.warehouse_id = ${warehouseId}`;
  return row ? `${Number(row.quantity)} worth ${Number(row.value).toFixed(2)}` : "none";
};
const journal = async (sourceType: string, sourceId: string) => {
  const rows = await admin<{ branch: string; line: string }[]>`
    select b.name as branch, a.code || ' ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text as line
    from public.journals j join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
    join public.branches b on b.id = j.branch_id
    where j.tenant_id = ${tenantA} and j.source_type = ${sourceType} and j.source_id = ${sourceId} order by l.line_no`;
  return rows.map((r) => `${r.branch}: ${r.line}`);
};
const lineNamed = (table: ReportTable, start: string) => table.rows.find((row) => typeof row.cells[0] === "string" && row.cells[0].startsWith(start));
const cell = (value: unknown) => (value instanceof Decimal ? value.toFixed(2) : value === null || value === undefined ? "0.00" : String(value));
const today = "2026-12-02";

/** For one branch: stock held by its warehouses, the stock account in its books, and whether its trial balance balances. */
async function branchBooks(branchId: string, to: string) {
  const valuation = await getStockReport(as.accountant, "valuation", { from: to, to, branchId, warehouseId: null, itemId: null }, today);
  const total = valuation.rows.find((row) => row.kind === "grand")!.cells[5];
  const difference = valuation.rows.find((row) => row.cells[1] === "Difference")!.cells[5];
  const trial = await getTrialBalance(as.accountant, { from: "2026-07-01", to, branchId, accountId: null });
  const grand = trial.rows.find((row) => row.kind === "grand")!.cells;
  const stockLine = lineNamed(trial, "1300")?.cells ?? [];
  const between = lineNamed(trial, "1320")?.cells ?? [];
  return {
    held: cell(total),
    difference: cell(difference),
    balanced: cell(grand[6]) === cell(grand[7]),
    stockInBooks: new Decimal(cell(stockLine[6])).minus(cell(stockLine[7])).toFixed(2),
    between: new Decimal(cell(between[6])).minus(cell(between[7])).toFixed(2),
  };
}

describe.skipIf(!hasDb)("stock transfers between branches", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB.userId})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${karachi}, ${tenantA}, 'Karachi', ${userIds.owner}), (${lahore}, ${tenantA}, 'Lahore', ${userIds.owner})`;
    await admin`insert into public.warehouses (id, tenant_id, branch_id, name, created_by) values
      (${karachiStore}, ${tenantA}, ${karachi}, 'Karachi store', ${userIds.owner}),
      (${karachiShop}, ${tenantA}, ${karachi}, 'Karachi shop', ${userIds.owner}),
      (${lahoreStore}, ${tenantA}, ${lahore}, 'Lahore store', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      ...[keeperK, keeperL, accountantL].map((who) => ({ tenant_id: tenantA, user_id: who.userId, email: who.email, role: who.role, branch_ids: who.branchIds, created_by: userIds.owner })),
      { tenant_id: tenantB, user_id: ownerB.userId, email: ownerB.email, role: "owner", branch_ids: null, created_by: ownerB.userId },
    ])}`;
    for (const [tenant, who] of [
      [tenantA, as.owner],
      [tenantB, ownerB],
    ] as const) {
      await admin`insert into public.company_setup (tenant_id, sales_tax_registered, accounts_template, completed_by) values (${tenant}, false, 'trading', ${who.userId})`;
      await setBaseCurrency(who, { code: "PKR", name: "Pakistani Rupee" });
      await seedAccounts(who, "trading");
      await openFiscalYear(who, { month: "7", year: "2026" });
    }
    const piece = (await addUnit(as.owner, { code: "pc", name: "Piece" })).id;
    await createItem(as.owner, { code: "HL-1", name: "Helmet", unit: piece, defaultPrice: "1000" });
    await createItem(as.owner, { code: "CH-2", name: "Chain", unit: piece, defaultPrice: "400" });
    await createItem(as.owner, { code: "GR-3", name: "Grip", unit: piece, defaultPrice: "50" });
    // Karachi's opening stock, posted the app's own way: stock against opening balance equity, in Karachi's books.
    const opening = await saveAdjustmentDraft(as.owner, "opening", null, {
      date: "2026-07-01",
      warehouseId: karachiStore,
      lines: [
        { itemCode: "HL-1", direction: "in", quantity: "10", unitCost: "600" },
        { itemCode: "CH-2", direction: "in", quantity: "3", unitCost: "100.01" },
        { itemCode: "GR-3", direction: "in", quantity: "5", unitCost: "0" },
      ],
    });
    await postAdjustment(as.owner, opening.id);
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("gives every chart the account between branches, which only these transfers post to", async () => {
    const [account] = await admin<{ code: string; name: string; is_control: boolean }[]>`select code, name, is_control from public.accounts where tenant_id = ${tenantA} and control_type = 'branch_transfers'`;
    expect(account).toEqual({ code: "1320", name: "Stock moving between branches", is_control: true });
    // Not a manual journal, and not an entry of any other kind.
    const id = account && (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = '1320'`)[0].id;
    const cash = (await admin<{ id: string }[]>`select id from public.accounts where tenant_id = ${tenantA} and code = '1111'`)[0].id;
    const manual = await codeOf(
      as.accountant,
      sql`select app.post_journal(${SENT}::date, 'manual_journal', ${randomUUID()}::uuid,
        ${JSON.stringify([{ account_id: id, debit: "5", credit: "0", description: "x" }, { account_id: cash, debit: "0", credit: "5", description: "x" }])}::jsonb, 'By hand', ${karachi}::uuid)`,
    );
    expect(manual).toBe("SE296");
  });

  it("sends at cost from Karachi, holds the goods on the road, and receives them in Lahore at the same cost", async () => {
    const before = { karachi: await branchBooks(karachi, SENT), lahore: await branchBooks(lahore, SENT) };
    expect(before.karachi).toEqual({ held: "6300.03", difference: "0.00", balanced: true, stockInBooks: "6300.03", between: "0.00" });

    // The Karachi warehouse sends; Lahore's warehouse is not one it sees, but it may send there.
    expect((await listPlaces(keeperK)).map((p) => `${p.warehouse} (${p.branch})`)).toEqual(["Karachi shop (Karachi)", "Karachi store (Karachi)", "Lahore store (Lahore)"]);
    const key = randomUUID();
    const send = { key, date: SENT, fromWarehouseId: karachiStore, toWarehouseId: lahoreStore, note: "Lorry LES-1234", lines: [{ itemCode: "HL-1", quantity: "4" }, { itemCode: "ch-2", quantity: "2" }, { itemCode: "GR-3", quantity: "5" }] };
    const sent = await sendBranchTransfer(keeperK, send);
    expect(sent).toEqual({ id: key, number: "BT-2627-00001" });
    // Pressed twice: one transfer. The same key with other figures is refused.
    expect(await sendBranchTransfer(keeperK, send)).toEqual(sent);
    await expect(sendBranchTransfer(keeperK, { ...send, date: "2026-11-21" })).rejects.toThrow("already sent with other details");
    // The same form brought back and filled in again for a second lorry is refused, not taken for the first.
    await expect(sendBranchTransfer(keeperK, { ...send, lines: [{ itemCode: "HL-1", quantity: "1" }] })).rejects.toThrow("already sent with other details");
    await expect(sendBranchTransfer(keeperK, { ...send, note: "Lorry 2" })).rejects.toThrow("already sent with other details");
    // Nothing is sent on a day still to come.
    await expect(sendBranchTransfer(keeperK, { ...send, key: randomUUID(), date: "2099-01-01" })).rejects.toThrow("nothing is sent or received on a day that has not come yet");

    // Out at the weighted-average cost: 4 x 600, and 2 of 3 chains worth 300.03 (rounded to the paisa), grips worth nothing.
    expect(await held("HL-1", karachiStore)).toBe("6 worth 3600.00");
    expect(await held("CH-2", karachiStore)).toBe("1 worth 100.01");
    expect(await held("HL-1", lahoreStore)).toBe("none");
    expect(await journal("stock_branch_transfer", key)).toEqual(["Karachi: 1320 2600.02 / 0", "Karachi: 1300 0 / 2600.02"]);

    // On the road: each branch's books agree with its warehouses, and the company's 1320 is what is on the road.
    const road = { karachi: await branchBooks(karachi, SENT), lahore: await branchBooks(lahore, SENT) };
    expect(road.karachi).toEqual({ held: "3700.01", difference: "0.00", balanced: true, stockInBooks: "3700.01", between: "2600.02" });
    expect(road.lahore).toMatchObject({ held: "0.00", difference: "0.00", balanced: true, stockInBooks: "0.00", between: "0.00" });

    // Lahore sees it coming and may receive it; Karachi's warehouse sees it but may not.
    expect((await listBranchTransfers(keeperL)).rows.map((r) => `${r.number} ${r.status} ${r.from} -> ${r.to} ${r.receivable}`)).toEqual([
      "BT-2627-00001 in_transit Karachi store (Karachi) -> Lahore store (Lahore) true",
    ]);
    expect((await listBranchTransfers(keeperK)).rows.map((r) => r.receivable)).toEqual([false]);
    await expect(receiveBranchTransfer(keeperK, key, ARRIVED)).rejects.toThrow("That transfer is not on its way to one of your branches.");
    // The warehouse never sees a cost; whoever keeps the books does, whichever end is theirs.
    const forKeeper = (await getBranchTransfer(keeperL, key))!;
    expect([forKeeper.value, ...forKeeper.lines.map((l) => l.value)]).toEqual([null, null, null, null]);
    expect((await getBranchTransfer(as.auditor, key))!.value?.toFixed(2)).toBe("2600.02");
    // A Lahore accountant sees no Karachi moves, so no cost until the goods have arrived in Lahore.
    expect((await getBranchTransfer(accountantL, key))!.value).toBeNull();
    expect(await codeOf(keeperL, sql`select value from public.stock_branch_transfers`)).toBe("42501");

    // Not before it was sent, not on a day still to come.
    await expect(receiveBranchTransfer(keeperL, key, "2026-11-19")).rejects.toThrow("on or after the day they were sent");
    await expect(receiveBranchTransfer(keeperL, key, "2099-01-01")).rejects.toThrow("on a day that has not come yet");
    expect(await receiveBranchTransfer(keeperL, key, ARRIVED)).toEqual({ number: "BT-2627-00001" });
    // Pressed twice: received once. Anyone else, or another day, is told it already was.
    expect(await receiveBranchTransfer(keeperL, key, ARRIVED)).toEqual({ number: "BT-2627-00001" });
    await expect(receiveBranchTransfer(as.owner, key, ARRIVED)).rejects.toThrow("already been received");
    expect((await getBranchTransfer(accountantL, key))!.value?.toFixed(2)).toBe("2600.02");

    // Arrived worth exactly what it left at, in Lahore's books.
    expect(await held("HL-1", lahoreStore)).toBe("4 worth 2400.00");
    expect(await held("CH-2", lahoreStore)).toBe("2 worth 200.02");
    expect(await held("GR-3", lahoreStore)).toBe("5 worth 0.00");
    expect(await journal("stock_branch_receipt", key)).toEqual(["Lahore: 1300 2600.02 / 0", "Lahore: 1320 0 / 2600.02"]);

    const after = { karachi: await branchBooks(karachi, ARRIVED), lahore: await branchBooks(lahore, ARRIVED) };
    expect(after.karachi).toEqual({ held: "3700.01", difference: "0.00", balanced: true, stockInBooks: "3700.01", between: "2600.02" });
    expect(after.lahore).toEqual({ held: "2600.02", difference: "0.00", balanced: true, stockInBooks: "2600.02", between: "-2600.02" });
    // For the whole company nothing was gained or lost, and nothing is on the road.
    const company = await getTrialBalance(as.accountant, { from: "2026-07-01", to: ARRIVED, branchId: null, accountId: null });
    expect(lineNamed(company, "1320")!.cells.slice(4).map(cell)).toEqual(["2600.02", "2600.02", "0.00", "0.00"]);
    expect(cell(lineNamed(company, "1300")!.cells[6])).toBe("6300.03");

    // Stock movement in the period: out of Karachi and into Lahore at one value; one item's moves name the transfer.
    const movement = await getStockReport(as.owner, "movement", { from: "2026-11-01", to: ARRIVED, branchId: null, warehouseId: null, itemId: null }, today);
    const moved = movement.rows.filter((row) => row.kind === "line" && row.cells[0] === "HL-1").map((row) => row.cells.map(cell).join(" "));
    expect(moved.join("\n")).toContain("Karachi store");
    expect(moved.join("\n")).toContain("Lahore store");
    const helmet = (await admin<{ id: string }[]>`select id from public.items where tenant_id = ${tenantA} and code = 'HL-1'`)[0].id;
    const moves = await getStockReport(as.owner, "movement", { from: "2026-11-01", to: ARRIVED, branchId: null, warehouseId: null, itemId: helmet }, today);
    expect(JSON.stringify(moves)).toContain("Transfer between branches BT-2627-00001");

    // Two audit rows the app's role could not have written, with before and after.
    const audit = await admin<{ action: string; before: unknown; after: { number: string } }[]>`select action, before, after from public.audit_log where tenant_id = ${tenantA} and entity = 'stock_branch_transfer' order by at`;
    expect(audit.map((a) => `${a.action} ${a.after.number}`)).toEqual(["stock_branch_transfer.send BT-2627-00001", "stock_branch_transfer.receive BT-2627-00001"]);
    expect(audit[1].before).toEqual({ status: "in_transit" });
    expect(await codeOf(keeperL, sql`insert into public.audit_log (tenant_id, actor_user_id, actor_role, action, entity) values (${tenantA}, ${keeperL.userId}, 'warehouse_manager', 'stock_branch_transfer.receive', 'stock_branch_transfer')`)).toBe("42501");
  });

  it("refuses what is not for this member, this branch or this stock", async () => {
    const send = (who: TenantContext, change: Record<string, unknown> = {}) =>
      sendBranchTransfer(who, { date: SENT, fromWarehouseId: karachiStore, toWarehouseId: lahoreStore, lines: [{ itemCode: "HL-1", quantity: "1" }], ...change });
    // Roles that do not move stock.
    for (const who of [as.auditor, as.salesperson]) await expect(send(who)).rejects.toThrow("Only an owner, an accountant or the warehouse can do that.");
    expect(await codeOf(as.auditor, sql`select app.send_branch_transfer(null, ${karachiStore}::uuid, ${lahoreStore}::uuid, ${SENT}::date, null, '[{"item":"00000000-0000-0000-0000-000000000000","quantity":"1"}]'::jsonb)`)).toBe("42501");
    // A member of Lahore does not send from Karachi; two warehouses of one branch are an ordinary transfer.
    await expect(send(keeperL)).rejects.toThrow("Send from one of your own warehouses");
    await expect(send(as.owner, { toWarehouseId: karachiShop })).rejects.toThrow("use an ordinary transfer");
    // More than the warehouse holds; nothing to send; an item of no company.
    await expect(send(as.owner, { lines: [{ itemCode: "HL-1", quantity: "7" }] })).rejects.toThrow("not enough in stock");
    await expect(send(as.owner, { lines: [] })).rejects.toThrow("Add at least one item to send.");
    expect(await codeOf(as.owner, sql`select app.send_branch_transfer(null, ${karachiStore}::uuid, ${lahoreStore}::uuid, ${SENT}::date, null, ${JSON.stringify([{ item: randomUUID(), quantity: "1" }])}::jsonb)`)).toBe("SE292");
    expect(await codeOf(as.owner, sql`select app.send_branch_transfer(null, ${karachiStore}::uuid, ${lahoreStore}::uuid, ${SENT}::date, null, '[{"item":"x","quantity":"-1"}]'::jsonb)`)).toBe("SE292");
    expect(await codeOf(as.owner, sql`select app.send_branch_transfer(null, ${karachiStore}::uuid, ${lahoreStore}::uuid, ${SENT}::date, null, ${JSON.stringify([{ item: randomUUID(), quantity: "lots" }])}::jsonb)`)).toBe("SE292");
    // Another company's owner sees nothing of this one and cannot send from it.
    expect((await listBranchTransfers(ownerB)).rows).toEqual([]);
    expect(await listPlaces(ownerB)).toEqual([]);
    expect(await codeOf(ownerB, sql`select app.send_branch_transfer(null, ${karachiStore}::uuid, ${lahoreStore}::uuid, ${SENT}::date, null, '[]'::jsonb)`)).toBe("SE291");
    // The app's role writes none of it by hand.
    expect(await codeOf(as.owner, sql`delete from public.stock_branch_transfers`)).toBe("42501");
    expect(await codeOf(as.owner, sql`update public.stock_branch_transfer_lines set quantity = 1`)).toBe("42501");
    // Nothing else moved: Karachi still holds what it held after the first transfer.
    expect(await held("HL-1", karachiStore)).toBe("6 worth 3600.00");
    // A closed day refuses, as for every document.
    await admin`update public.fiscal_periods set locked_at = now(), locked_by = ${userIds.owner} where tenant_id = ${tenantA} and ${SENT}::date between starts_on and ends_on`;
    try {
      await expect(send(as.owner)).rejects.toThrow(/locked|closed/i);
    } finally {
      await admin`update public.fiscal_periods set locked_at = null, locked_by = null where tenant_id = ${tenantA} and ${SENT}::date between starts_on and ends_on`;
    }
  });
});
