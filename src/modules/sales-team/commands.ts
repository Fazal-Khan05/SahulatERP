import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { audit, isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { readSalesPerson, type RawSalesPerson } from "./rules";
import { salesPeople } from "./schema";

// The sales team by code and name. Only the owner changes it here; the database checks that again.
// Someone on the employee list takes their code and name from there, and a member of the company is
// added by the database when they join (drizzle/0055_sales_people.sql).

function requireOwner(ctx: TenantContext): void {
  if (!can(ctx.role, "sales_team.manage")) throw new UserError("Only the owner changes the sales team.");
}

const NOT_HERE = "That salesperson was not found.";

function refused(error: unknown): never {
  if (error instanceof UserError) throw error;
  const code = pgCode(error);
  if (code === "23505") throw new UserError("Another salesperson or employee already has this code.");
  if (code === "SE462") throw new UserError("This person is on the employee list. Change their code and name there.");
  throw error;
}

/** Adds someone who sells, with or without a code of the company's own. They need no login and no employee record. */
export async function addSalesPerson(ctx: TenantContext, raw: RawSalesPerson): Promise<{ id: string; code: string }> {
  requireOwner(ctx);
  const read = readSalesPerson(raw);
  if (!read.ok) throw new UserError(read.reason);
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      let code = read.code;
      if (code === null) {
        const [next] = await tx.execute<{ code: string }>(sql`select app.next_sales_person_code() as code`);
        code = next.code;
      }
      // Written column by column: the app may give the code and the name, never whose login or employee it is.
      const [row] = await tx.execute<{ id: string }>(sql`
        insert into public.sales_people (tenant_id, code, name, created_by, updated_by)
        values (${ctx.tenantId}, ${code}, ${read.name}, ${ctx.userId}, ${ctx.userId}) returning id`);
      await audit(tx, ctx, { action: "sales_person.create", entity: "sales_person", entityId: row.id, after: { code, name: read.name } });
      return { id: row.id, code };
    });
  } catch (error) {
    refused(error);
  }
}

/** The new code and name of someone who is not on the employee list. */
export async function renameSalesPerson(ctx: TenantContext, id: unknown, raw: RawSalesPerson): Promise<void> {
  requireOwner(ctx);
  if (!isUuid(id)) throw new UserError(NOT_HERE);
  const read = readSalesPerson(raw);
  if (!read.ok) throw new UserError(read.reason);
  if (read.code === null) throw new UserError("Enter a code, such as S-012.");
  await change(ctx, id, { code: read.code, name: read.name }, "sales_person.update");
}

/** Stops offering someone for new sales, or offers them again. Their old sales and commission stay as they are. */
export async function setSalesPersonOffered(ctx: TenantContext, id: unknown, active: boolean): Promise<void> {
  requireOwner(ctx);
  if (!isUuid(id)) throw new UserError(NOT_HERE);
  await change(ctx, id, { active }, active ? "sales_person.offer" : "sales_person.stop");
}

async function change(ctx: TenantContext, id: string, values: { code: string; name: string } | { active: boolean }, action: string): Promise<void> {
  const mine = and(eq(salesPeople.tenantId, ctx.tenantId), eq(salesPeople.id, id));
  try {
    await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [before] = await tx.select({ code: salesPeople.code, name: salesPeople.name, active: salesPeople.active }).from(salesPeople).where(mine).for("update");
      if (!before) throw new UserError(NOT_HERE);
      const [after] = await tx
        .update(salesPeople)
        .set({ ...values, updatedAt: sql`now()`, updatedBy: ctx.userId })
        .where(mine)
        .returning({ code: salesPeople.code, name: salesPeople.name, active: salesPeople.active });
      if (!after) throw new UserError(NOT_HERE);
      await audit(tx, ctx, { action, entity: "sales_person", entityId: id, before, after });
    });
  } catch (error) {
    refused(error);
  }
}
