import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { isUuid, withTenant } from "@/db";
import { isIsoDate } from "@/modules/currencies/rules";
import { UserError, pgCode } from "@/lib/errors";
import { selectItemsByCode } from "@/modules/inventory/queries";
import { QUANTITY_SCALE, readTransfer, type RawTransfer } from "@/modules/inventory/rules";
import { periodRefusal } from "@/modules/numbering/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";

// Sending stock to another branch and receiving it there. Each is one call to the database's own
// function (drizzle/0050_branch_transfers_members.sql), which moves the stock, posts the step's
// journal in that step's branch and writes the audit row in the same transaction, or refuses.

const ONLY_WAREHOUSE = "Only an owner, an accountant or the warehouse can do that.";

/** What to tell someone whose transfer the database refused, or null for anything unexpected. */
function refusal(error: unknown, date: string): UserError | null {
  const code = pgCode(error);
  const closed = periodRefusal(code, date);
  if (closed) return new UserError(closed);
  if (code === "SE015") return new UserError("That date is before the day the books were opened.");
  if (code === "SE060") return new UserError("There is not enough in stock for this transfer. Stock never goes below zero; check the quantities against what the warehouse holds.");
  if (code === "SE064") return new UserError("The chart of accounts has no account for stock moving between branches. Set the company up first.");
  if (code === "SE290") return new UserError("That transfer is not on its way to one of your branches.");
  if (code === "SE291") return new UserError("Send from one of your own warehouses to a warehouse of another branch. Between two warehouses of one branch, use an ordinary transfer.");
  if (code === "SE292") return new UserError("Check the lines: each is one of the company's items, once, with a quantity above nothing.");
  if (code === "SE293") return new UserError("This transfer has already been received.");
  if (code === "SE294") return new UserError("That date will not do: nothing is sent or received on a day that has not come yet, and goods are received on or after the day they were sent.");
  if (code === "SE295") return new UserError("This form was already sent with other details. Open the transfers list to see what was sent.");
  if (code === "42501") return new UserError("Your role cannot do that.");
  return null;
}

/** Sends goods from a warehouse of the member's own to a warehouse of another branch. `key` makes a second press of the button the same transfer. */
export async function sendBranchTransfer(ctx: TenantContext, raw: RawTransfer & { key?: unknown }): Promise<{ id: string; number: string }> {
  if (!can(ctx.role, "stock_transfer.manage")) throw new UserError(ONLY_WAREHOUSE);
  const read = readTransfer(raw);
  if (!read.ok) throw new UserError(read.reason);
  const draft = read.draft;
  if (draft.lines.length === 0) throw new UserError("Add at least one item to send.");
  if (!isUuid(draft.fromWarehouseId) || !isUuid(draft.toWarehouseId)) throw new UserError("Choose the two warehouses from the lists.");
  const id = isUuid(raw.key) ? raw.key : randomUUID();
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const found = await selectItemsByCode(
        tx,
        ctx.tenantId,
        draft.lines.map((line) => line.itemCode),
      );
      const lines = draft.lines.map((line, index) => {
        const item = found.get(line.itemCode.toLowerCase());
        if (!item) throw new UserError(`Line ${index + 1}: there is no item with the code ${line.itemCode}.`);
        return { item: item.id, quantity: line.quantity.toFixed(QUANTITY_SCALE) };
      });
      const [row] = await tx.execute<{ number: string }>(
        sql`select app.send_branch_transfer(${id}::uuid, ${draft.fromWarehouseId}::uuid, ${draft.toWarehouseId}::uuid, ${draft.date}::date, ${draft.note}, ${JSON.stringify(lines)}::jsonb) as number`,
      );
      return { id, number: row.number };
    });
  } catch (error) {
    throw refusal(error, draft.date) ?? error;
  }
}

/** Receives a transfer on its way to one of the member's branches: all of it arrives, worth what it left at. */
export async function receiveBranchTransfer(ctx: TenantContext, id: unknown, rawDate: unknown): Promise<{ number: string }> {
  if (!can(ctx.role, "stock_transfer.manage")) throw new UserError(ONLY_WAREHOUSE);
  if (!isUuid(id)) throw new UserError("That transfer is not on its way to one of your branches.");
  if (!isIsoDate(rawDate)) throw new UserError("Enter the day the goods arrived.");
  const date = rawDate;
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ number: string }>(sql`select app.receive_branch_transfer(${id}::uuid, ${date}::date) as number`);
      return { number: row.number };
    });
  } catch (error) {
    throw refusal(error, date) ?? error;
  }
}
