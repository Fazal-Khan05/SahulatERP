import "server-only";
import { sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { UserError } from "@/lib/errors";
import { can, type MemberRole, type TenantContext } from "@/modules/tenant/rules";
import type { SalesPerson } from "./rules";

/**
 * Everyone a sale is or was credited to, by name, inside a transaction the caller already holds.
 * Those who read sales are given the whole team; anyone else only themselves and the people below
 * them (app.sales_team, drizzle/0058_sales_people.sql).
 */
export async function selectSalesTeam(tx: Tx): Promise<SalesPerson[]> {
  const rows = await tx.execute<{
    person_id: string;
    code: string;
    name: string;
    same_as: string | null;
    on_payroll: boolean;
    has_left: boolean;
    active: boolean;
    offered: boolean;
    signs_in: boolean;
    member_role: MemberRole | null;
    email: string | null;
  }>(sql`select * from app.sales_team()`);
  return rows.map((row) => ({
    id: row.person_id,
    code: row.code,
    name: row.name,
    sameAs: row.same_as,
    onPayroll: row.on_payroll,
    hasLeft: row.has_left,
    active: row.active,
    offered: row.offered,
    signsIn: row.signs_in,
    role: row.member_role,
    email: row.email,
  }));
}

/** The team for a sales screen. */
export async function listSalesPeople(ctx: TenantContext): Promise<SalesPerson[]> {
  if (!can(ctx.role, "sales.read")) throw new UserError("Your role does not include sales documents.");
  return withTenant(ctx.userId, ctx.tenantId, (tx) => selectSalesTeam(tx));
}

/** The team for its own page. */
export async function listSalesTeam(ctx: TenantContext): Promise<SalesPerson[]> {
  if (!can(ctx.role, "sales_team.read")) throw new UserError("Your role does not include the sales team.");
  return withTenant(ctx.userId, ctx.tenantId, (tx) => selectSalesTeam(tx));
}

/** Who the reader is on the sales team: their own id, or the person their login was given to when that person already sold without one. */
export async function getMyPersonId(ctx: TenantContext): Promise<string> {
  const [row] = await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute<{ same_as: string | null }>(sql`select same_as from public.sales_people where tenant_id = ${ctx.tenantId} and id = ${ctx.userId}`));
  return row?.same_as ?? ctx.userId;
}
