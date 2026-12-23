import "server-only";
import Decimal from "decimal.js";
import { sql, type SQL } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { UserError } from "@/lib/errors";
import type { ReportTable } from "@/modules/reports/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { SALES_REPORTS, SALES_REPORT_PERMISSION, monthLabel, salesBreakdownTable, salesRegisterTable, type RegisterRow, type SalesFilter, type SalesGroup, type SalesReportKey, type SalesRow } from "./rules";

// The sales analysis, read from posted invoices and credit notes, through the signed-in
// member's own access: row-level security decides which documents the reader sees, and a member
// limited to some branches sees those branches' only. What goods cost is read only for those who
// may see it (stock.cost.read), and the books' Sales account only for those who read the books.

const d = (value: string | null | undefined) => new Decimal(value ?? "0");

/** Refuses a member who may not read the sales analysis. */
export function requireSalesReport(ctx: TenantContext): void {
  if (!can(ctx.role, SALES_REPORT_PERMISSION)) throw new UserError("Only an owner, an accountant, an auditor or the sales manager can see the sales reports.");
}

/**
 * The posted invoices and credit notes of the period, signed (a credit note takes back), added up
 * by customer, item, month or salesperson, with what their goods cost for a member who may see
 * that (null for anyone else). Read and added up in one pass by app.sales_analysis (the speed
 * check, drizzle/0053_speed_check.sql), which answers the members the tables' policies answer:
 * read through the policies line by line, a month of a large company did not come back.
 */
function analysis(filter: SalesFilter, by: "customer" | "item" | "month" | "salesperson"): SQL {
  return sql`app.sales_analysis(${filter.from}::date, ${filter.to}::date, ${filter.branchId}::uuid, ${by}::text)`;
}

type Grouped = { label: string; detail: string | null; unit: string | null; quantity: string | null; amount: string; cost: string | null };

/** The sales of the period added up by customer, item, salesperson, city or month. */
async function grouped(tx: Tx, ctx: TenantContext, filter: SalesFilter, group: SalesGroup, withCost: boolean): Promise<SalesRow[]> {
  const cost = withCost ? sql`round(sum(x.cost), 4)::text` : sql`null::text`;
  let rows: Grouped[];
  switch (group) {
    case "customer":
      rows = [...(await tx.execute<Grouped>(sql`
        select max(cu.name) || coalesce(' (' || max(cu.code) || ')', '') as label, null::text as detail, null::text as unit, null::text as quantity, round(sum(x.amount), 4)::text as amount, ${cost} as cost
        from ${analysis(filter, "customer")} x
        join public.customers cu on cu.tenant_id = ${ctx.tenantId} and cu.id = x.key
        group by x.key`))];
      break;
    case "item":
      rows = [...(await tx.execute<Grouped>(sql`
        select max(i.code) as label, max(i.name) as detail, max(u.code) as unit, sum(x.quantity)::text as quantity, round(sum(x.amount), 4)::text as amount, ${cost} as cost
        from ${analysis(filter, "item")} x
        join public.items i on i.tenant_id = ${ctx.tenantId} and i.id = x.key
        join public.units u on u.tenant_id = i.tenant_id and u.id = i.base_unit_id
        group by x.key`))];
      break;
    case "city":
      // Added up by customer in the database, then by the city on each customer's main address.
      rows = [...(await tx.execute<Grouped>(sql`
        select coalesce(city.city, 'No city recorded') as label, null::text as detail, null::text as unit, null::text as quantity, round(sum(x.amount), 4)::text as amount, ${cost} as cost
        from ${analysis(filter, "customer")} x
        left join lateral (
          select nullif(btrim(a.city), '') as city from public.party_addresses a
          where a.tenant_id = ${ctx.tenantId} and a.customer_id = x.key order by a.is_primary desc, a.created_at limit 1) city on true
        group by coalesce(city.city, 'No city recorded')`))];
      break;
    case "month":
      rows = [...(await tx.execute<Grouped>(sql`
        select x.month as label, null::text as detail, null::text as unit, null::text as quantity, round(sum(x.amount), 4)::text as amount, ${cost} as cost
        from ${analysis(filter, "month")} x
        group by x.month`))].map((row) => ({ ...row, label: monthLabel(row.label) }));
      break;
    case "salesperson":
      // Each line counts each person's share: its own, or its invoice line's for a credit note, or the document's one salesperson in full.
      rows = [...(await tx.execute<Grouped>(sql`
        with people as materialized (
          -- By code and name; a login given to someone who already sold without one counts as that person.
          select s.id, coalesce(s.same_as, s.id) as person, p.code || ' ' || p.name as label
          from public.sales_people s
          join public.sales_people p on p.tenant_id = s.tenant_id and p.id = coalesce(s.same_as, s.id)
          where s.tenant_id = ${ctx.tenantId})
        select coalesce(max(sp.label), 'No salesperson') as label,
               null::text as detail, null::text as unit, null::text as quantity,
               round(sum(x.amount), 4)::text as amount, ${cost} as cost
        from ${analysis(filter, "salesperson")} x
        left join people sp on sp.id = x.key
        group by coalesce(sp.person, x.key)`))];
      break;
  }
  return rows.map((row) => ({ label: row.label, detail: row.detail, quantity: row.quantity === null ? null : d(row.quantity), unit: row.unit, amount: d(row.amount), cost: row.cost === null ? null : d(row.cost) }));
}

/** The Sales account in the books for the period (credits less debits), for the branch; null for a reader who cannot read the books. */
async function booksSales(tx: Tx, ctx: TenantContext, filter: SalesFilter): Promise<Decimal | null> {
  if (!can(ctx.role, "report.read")) return null;
  const [row] = await tx.execute<{ net: string }>(sql`
    select coalesce(sum(jl.credit - jl.debit), 0)::text as net
    from public.journal_lines jl
    join public.journals j on j.tenant_id = jl.tenant_id and j.id = jl.journal_id
    join public.accounts a on a.tenant_id = jl.tenant_id and a.id = jl.account_id
    where jl.tenant_id = ${ctx.tenantId} and a.is_control and a.control_type = 'sales'
      and j.journal_date between ${filter.from}::date and ${filter.to}::date
      and (${filter.branchId}::uuid is null or j.branch_id = ${filter.branchId}::uuid)`);
  return d(row?.net);
}

async function register(tx: Tx, ctx: TenantContext, filter: SalesFilter): Promise<RegisterRow[]> {
  const rows = await tx.execute<{ document_date: string; kind: "invoice" | "credit_note"; number: string; customer: string; salesperson: string; amount: string; tax: string; total: string }>(sql`
    -- Who sold each document, named in one pass by app.sales_register_people (the speed check):
    -- looked up document by document through the policies, a year took nearly three seconds.
    select s.document_date::text, s.kind, s.number, s.buyer_name as customer, coalesce(w.salespeople, '') as salesperson,
      ((case when s.kind = 'credit_note' then -1 else 1 end) * s.value_total * s.exchange_rate)::text as amount,
      ((case when s.kind = 'credit_note' then -1 else 1 end) * (s.total - s.value_total) * s.exchange_rate)::text as tax,
      ((case when s.kind = 'credit_note' then -1 else 1 end) * s.total * s.exchange_rate)::text as total
    from public.sales_documents s
    left join app.sales_register_people(${filter.from}::date, ${filter.to}::date, ${filter.branchId}::uuid) w on w.document_id = s.id
    where s.tenant_id = ${ctx.tenantId} and s.kind in ('invoice', 'credit_note') and s.status = 'submitted'
      and s.document_date between ${filter.from}::date and ${filter.to}::date
      and (${filter.branchId}::uuid is null or s.branch_id = ${filter.branchId}::uuid)
    order by s.document_date, s.number`);
  return rows.map((row) => ({ date: row.document_date, kind: row.kind, number: row.number, customer: row.customer, salesperson: row.salesperson, amount: d(row.amount), tax: d(row.tax), total: d(row.total) }));
}

/** One sales report, as a table, for the screen, the printer and the file alike. */
export async function getSalesReport(ctx: TenantContext, report: SalesReportKey, filter: SalesFilter): Promise<ReportTable> {
  requireSalesReport(ctx);
  const group = SALES_REPORTS[report].group;
  const withCost = can(ctx.role, "stock.cost.read");
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    if (group === null) {
      const [rows, books] = await Promise.all([register(tx, ctx, filter), booksSales(tx, ctx, filter)]);
      return salesRegisterTable(rows, books, filter);
    }
    const [rows, books] = await Promise.all([grouped(tx, ctx, filter, group, withCost), booksSales(tx, ctx, filter)]);
    return salesBreakdownTable(report as Exclude<SalesReportKey, "sales-register">, rows, books, filter);
  });
}
