import "server-only";
import Decimal from "decimal.js";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { isUuid, withTenant, type Tx } from "@/db";
import { items, units } from "@/modules/items/schema";
import { stockMoves } from "@/modules/inventory/schema";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { stockBranchTransferLines, stockBranchTransfers } from "./schema";

// Transfers between branches as the database holds them. Row-level security decides what the
// reader sees: a transfer either end of which is in the member's branches. What the goods cost
// is read from the stock moves, only by those who may see a cost.

export type BranchTransferStatus = "in_transit" | "received";

/** A warehouse of the company with its branch: where goods may be sent, and how a transfer's two ends are named. */
export type Place = { warehouseId: string; warehouse: string; branchId: string; branch: string };

/** Every warehouse of the company, whichever branch, for whoever may read transfers. */
export async function selectPlaces(tx: Tx): Promise<Place[]> {
  const rows = await tx.execute<{ warehouse_id: string; warehouse_name: string; branch_id: string; branch_name: string }>(sql`select * from app.branch_transfer_places()`);
  return rows.map((row) => ({ warehouseId: row.warehouse_id, warehouse: row.warehouse_name, branchId: row.branch_id, branch: row.branch_name }));
}

export async function listPlaces(ctx: TenantContext): Promise<Place[]> {
  if (!can(ctx.role, "stock_transfer.read")) return [];
  return withTenant(ctx.userId, ctx.tenantId, (tx) => selectPlaces(tx));
}

const placeName = (places: Map<string, Place>, id: string) => {
  const place = places.get(id);
  return place ? `${place.warehouse} (${place.branch})` : "A warehouse";
};

export type BranchTransferRow = {
  id: string;
  number: string;
  status: BranchTransferStatus;
  sentDate: string;
  receivedDate: string | null;
  from: string;
  to: string;
  /** Whether this member may receive it: it is on the road to one of their branches. */
  receivable: boolean;
  lines: number;
};

export const BRANCH_TRANSFER_LIST_LIMIT = 200;

/** Whether a member of these branches may receive into this branch. */
export const receivesInto = (ctx: Pick<TenantContext, "role" | "branchIds">, branchId: string) =>
  can(ctx.role, "stock_transfer.manage") && (ctx.branchIds === null || ctx.branchIds.includes(branchId));

/** The newest transfers between branches, those still on the road first. */
export async function listBranchTransfers(ctx: TenantContext): Promise<{ rows: BranchTransferRow[]; more: boolean }> {
  if (!can(ctx.role, "stock_transfer.read")) return { rows: [], more: false };
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [found, places] = await Promise.all([
      tx
        .select({
          id: stockBranchTransfers.id,
          number: stockBranchTransfers.number,
          status: stockBranchTransfers.status,
          sentDate: stockBranchTransfers.sentDate,
          receivedDate: stockBranchTransfers.receivedDate,
          fromWarehouseId: stockBranchTransfers.fromWarehouseId,
          toWarehouseId: stockBranchTransfers.toWarehouseId,
          toBranchId: stockBranchTransfers.toBranchId,
          lines: sql<number>`(select count(*)::int from public.stock_branch_transfer_lines l where l.tenant_id = ${stockBranchTransfers.tenantId} and l.transfer_id = ${stockBranchTransfers.id})`,
        })
        .from(stockBranchTransfers)
        .where(eq(stockBranchTransfers.tenantId, ctx.tenantId))
        .orderBy(sql`${stockBranchTransfers.status} = 'received'`, desc(stockBranchTransfers.sentDate), desc(stockBranchTransfers.number))
        .limit(BRANCH_TRANSFER_LIST_LIMIT + 1),
      selectPlaces(tx),
    ]);
    const byId = new Map(places.map((place) => [place.warehouseId, place]));
    return {
      rows: found.slice(0, BRANCH_TRANSFER_LIST_LIMIT).map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status as BranchTransferStatus,
        sentDate: row.sentDate,
        receivedDate: row.receivedDate,
        from: placeName(byId, row.fromWarehouseId),
        to: placeName(byId, row.toWarehouseId),
        receivable: row.status === "in_transit" && receivesInto(ctx, row.toBranchId),
        lines: row.lines,
      })),
      more: found.length > BRANCH_TRANSFER_LIST_LIMIT,
    };
  });
}

export type BranchTransferLine = { id: string; lineNo: number; code: string; name: string; unit: string; quantity: Decimal; /** What it left at; null for a role that does not see costs. */ value: Decimal | null };
export type BranchTransfer = {
  id: string;
  number: string;
  status: BranchTransferStatus;
  sentDate: string;
  receivedDate: string | null;
  from: string;
  to: string;
  fromBranchId: string;
  toBranchId: string;
  note: string | null;
  receivable: boolean;
  lines: BranchTransferLine[];
  /** The sum of the lines; null for a role that does not see costs. */
  value: Decimal | null;
};

/** One transfer between branches, or null when there is none this member may see. */
export async function getBranchTransfer(ctx: TenantContext, id: string): Promise<BranchTransfer | null> {
  if (!can(ctx.role, "stock_transfer.read") || !isUuid(id)) return null;
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [head] = await tx
      .select({
        id: stockBranchTransfers.id,
        number: stockBranchTransfers.number,
        status: stockBranchTransfers.status,
        sentDate: stockBranchTransfers.sentDate,
        receivedDate: stockBranchTransfers.receivedDate,
        fromWarehouseId: stockBranchTransfers.fromWarehouseId,
        toWarehouseId: stockBranchTransfers.toWarehouseId,
        fromBranchId: stockBranchTransfers.fromBranchId,
        toBranchId: stockBranchTransfers.toBranchId,
        note: stockBranchTransfers.note,
      })
      .from(stockBranchTransfers)
      .where(and(eq(stockBranchTransfers.tenantId, ctx.tenantId), eq(stockBranchTransfers.id, id)));
    if (!head) return null;
    const costs = can(ctx.role, "stock.cost.read");
    const [lines, places, moves] = await Promise.all([
      tx
        .select({ id: stockBranchTransferLines.id, lineNo: stockBranchTransferLines.lineNo, code: items.code, name: items.name, unit: units.code, quantity: stockBranchTransferLines.quantity })
        .from(stockBranchTransferLines)
        .innerJoin(items, and(eq(items.tenantId, stockBranchTransferLines.tenantId), eq(items.id, stockBranchTransferLines.itemId)))
        .innerJoin(units, and(eq(units.tenantId, items.tenantId), eq(units.id, items.baseUnitId)))
        .where(and(eq(stockBranchTransferLines.tenantId, ctx.tenantId), eq(stockBranchTransferLines.transferId, head.id)))
        .orderBy(asc(stockBranchTransferLines.lineNo)),
      selectPlaces(tx),
      // What each line left at: its move out of the sending warehouse. A member of the receiving
      // branch only does not see that warehouse's moves, and reads the move in instead.
      costs
        ? tx
            .select({ lineId: stockMoves.sourceLineId, value: sql<string>`abs(${stockMoves.value})::text` })
            .from(stockMoves)
            .where(and(eq(stockMoves.tenantId, ctx.tenantId), eq(stockMoves.sourceType, "stock_branch_transfer"), eq(stockMoves.sourceId, head.id)))
        : Promise.resolve([]),
    ]);
    const valueOf = new Map(moves.filter((move): move is { lineId: string; value: string } => move.lineId !== null).map((move) => [move.lineId, new Decimal(move.value)]));
    const byId = new Map(places.map((place) => [place.warehouseId, place]));
    const shown = lines.map((line) => ({ ...line, quantity: new Decimal(line.quantity), value: costs ? (valueOf.get(line.id) ?? null) : null }));
    // A cost is shown whole or not at all: a member who sees neither end's moves sees none.
    const whole = costs && shown.every((line) => line.value !== null);
    return {
      id: head.id,
      number: head.number,
      status: head.status as BranchTransferStatus,
      sentDate: head.sentDate,
      receivedDate: head.receivedDate,
      from: placeName(byId, head.fromWarehouseId),
      to: placeName(byId, head.toWarehouseId),
      fromBranchId: head.fromBranchId,
      toBranchId: head.toBranchId,
      note: head.note,
      receivable: head.status === "in_transit" && receivesInto(ctx, head.toBranchId),
      lines: shown.map((line) => ({ ...line, value: whole ? line.value : null })),
      value: whole ? shown.reduce((sum, line) => sum.plus(line.value!), new Decimal(0)) : null,
    };
  });
}
