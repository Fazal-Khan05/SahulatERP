import "server-only";
import Decimal from "decimal.js";
import { sql, type SQL } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { requireSalesReport } from "@/modules/sales-reports/queries";
import type { TenantContext } from "@/modules/tenant/rules";
import { addUp, type BuyerRow, type ListFilter, type Product, type ProductFilter, type ProductRow, type ProductSummary, type SaleRow, type Sort } from "./rules";

// The product summary, read by app.product_sales and app.product_sales_totals
// (drizzle/0055_product_summary.sql): the same documents, signed the same way, for the same
// members and branches as the sales reports, so the totals of a period are Sales by item's.

const d = (value: string) => new Decimal(value);

/** How many sales or customers the screen shows; a file has them all. */
export const BUYERS_SHOWN = 300;
/** How many products the list shows; a file has them all. */
export const PRODUCTS_SHOWN = 200;

const sales = (filter: ProductFilter): SQL => sql`app.product_sales(${filter.itemId}::uuid, ${filter.from}::date, ${filter.to}::date, ${filter.branchId}::uuid)`;

/** Who bought, as written on the invoice; a counter sale with no name on it is a walk-in customer's. */
const BUYER = sql`coalesce(nullif(btrim(x.buyer_name), ''), 'Walk-in customer')`;

/** Each sale and return of the product, newest first. Who sold it is named as the sales register names them. */
async function eachSale(tx: Tx, filter: ProductFilter, limit: number | null): Promise<{ rows: SaleRow[]; found: number }> {
  const rows = await tx.execute<{ id: string; kind: SaleRow["kind"]; number: string; date: string; customer: string; counter: boolean; quantity: string; amount: string; salesperson: string; found: number }>(sql`
    with shown as materialized (
      select x.*, ${BUYER} as customer, count(*) over ()::int as found from ${sales(filter)} x
      order by x.document_date desc, x.number desc limit ${limit}::int
    )
    select s.document_id as id, s.kind, s.number, s.document_date::text as date, s.customer, s.counter, s.quantity::text, s.amount::text, coalesce(w.salespeople, '') as salesperson, s.found
    from shown s
    left join app.sales_register_people((select min(document_date) from shown), (select max(document_date) from shown), ${filter.branchId}::uuid) w on w.document_id = s.document_id
    order by s.document_date desc, s.number desc`);
  return {
    rows: rows.map((row) => ({ documentId: row.id, kind: row.kind, number: row.number, date: row.date, customer: row.customer, counter: row.counter, quantity: d(row.quantity), amount: d(row.amount), salesperson: row.salesperson })),
    found: rows[0]?.found ?? 0,
  };
}

/** Each customer who bought the product, largest first. Buyers at the counter are told apart by the name typed there. */
async function eachCustomer(tx: Tx, ctx: TenantContext, filter: ProductFilter, limit: number | null): Promise<{ rows: BuyerRow[]; found: number; times: number }> {
  const rows = await tx.execute<{ customer: string; times: number; quantity: string; amount: string; last: string | null; found: number; all_times: number }>(sql`
    with bought as (
      select x.customer_id, x.counter, case when x.counter then lower(${BUYER}) end as walk_in, (array_agg(${BUYER} order by x.document_date desc, x.number desc))[1] as buyer,
        count(*) filter (where x.kind = 'invoice')::int as times, sum(x.quantity) as quantity, sum(x.amount) as amount,
        max(x.document_date) filter (where x.kind = 'invoice') as last
      from ${sales(filter)} x group by 1, 2, 3
    )
    select case when not b.counter then cu.name || coalesce(' (' || cu.code || ')', '') when b.buyer = 'Walk-in customer' then b.buyer else b.buyer || ' (walk-in)' end as customer,
      b.times, b.quantity::text, b.amount::text, b.last::text, count(*) over ()::int as found, (sum(b.times) over ())::int as all_times
    from bought b
    join public.customers cu on cu.tenant_id = ${ctx.tenantId} and cu.id = b.customer_id
    order by b.amount desc, customer limit ${limit}::int`);
  return {
    rows: rows.map((row) => ({ customer: row.customer, times: row.times, quantity: d(row.quantity), amount: d(row.amount), last: row.last })),
    found: rows[0]?.found ?? 0,
    times: rows[0]?.all_times ?? 0,
  };
}

/** The summary of one product, or null when it is not one of this company's. `limit` is the most sales or customers to list; null for all. */
export async function getProductSummary(ctx: TenantContext, filter: ProductFilter, yearStart: string, limit: number | null = BUYERS_SHOWN): Promise<ProductSummary | null> {
  requireSalesReport(ctx);
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [product] = await tx.execute<Product>(sql`
      select i.id, i.code, i.name, u.code as unit from public.items i
      join public.units u on u.tenant_id = i.tenant_id and u.id = i.base_unit_id
      where i.tenant_id = ${ctx.tenantId} and i.id = ${filter.itemId}::uuid`);
    if (!product) return null;
    const days = await tx.execute<{ date: string; counter: string; bulk: string; returned: string; amount: string }>(sql`
      select x.document_date::text as date,
        coalesce(sum(x.quantity) filter (where x.kind = 'invoice' and x.counter), 0)::text as counter,
        coalesce(sum(x.quantity) filter (where x.kind = 'invoice' and not x.counter), 0)::text as bulk,
        coalesce(-sum(x.quantity) filter (where x.kind = 'credit_note'), 0)::text as returned,
        sum(x.amount)::text as amount
      from ${sales(filter)} x group by x.document_date`);
    const periods = addUp(
      days.map((day) => ({ date: day.date, counter: d(day.counter), bulk: d(day.bulk), returned: d(day.returned), amount: d(day.amount) })),
      filter.by,
      yearStart,
    );
    const buyers = filter.view === "customers" ? { view: "customers" as const, ...(await eachCustomer(tx, ctx, filter, limit)) } : { view: "sales" as const, ...(await eachSale(tx, filter, limit)) };
    return { product, filter, yearStart, periods, buyers };
  });
}

const ORDER: Record<Sort, SQL> = { code: sql`lower(i.code)`, name: sql`lower(i.name)`, today: sql`coalesce(t.today, 0)`, month: sql`coalesce(t.month, 0)`, year: sql`coalesce(t.year, 0)` };

/** Every current product, and any archived one that sold this year, with what was sold of it today, this month and this fiscal year. */
export async function listProductSales(ctx: TenantContext, filter: ListFilter, dates: { yearStart: string; today: string }, limit: number | null = PRODUCTS_SHOWN): Promise<{ rows: ProductRow[]; more: boolean }> {
  requireSalesReport(ctx);
  const rows = await withTenant(ctx.userId, ctx.tenantId, (tx) =>
    tx.execute<Product & { today: string; month: string; year: string }>(sql`
      select i.id, i.code, i.name, u.code as unit, coalesce(t.today, 0)::text as today, coalesce(t.month, 0)::text as month, coalesce(t.year, 0)::text as year
      from public.items i
      join public.units u on u.tenant_id = i.tenant_id and u.id = i.base_unit_id
      left join app.product_sales_totals(${dates.today}::date, ${`${dates.today.slice(0, 7)}-01`}::date, ${dates.yearStart}::date, ${filter.branchId}::uuid) t on t.item_id = i.id
      where i.tenant_id = ${ctx.tenantId} and (i.archived_at is null or t.item_id is not null)
      order by ${ORDER[filter.sort]} ${filter.descending ? sql`desc` : sql`asc`}, lower(i.code)
      limit ${limit === null ? null : limit + 1}::int`),
  );
  const shown = limit === null ? rows : rows.slice(0, limit);
  return { rows: shown.map((row) => ({ id: row.id, code: row.code, name: row.name, unit: row.unit, today: d(row.today), month: d(row.month), year: d(row.year) })), more: rows.length > shown.length };
}
