import "server-only";
import Decimal from "decimal.js";
import { sql, type SQL } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { todayIso } from "@/lib/format";
import { selectSalesTeam } from "@/modules/sales-team/queries";
import { canonicalId, personLabel, worksElsewhere, type SalesPerson } from "@/modules/sales-team/rules";
import { can, seesBranch, type TenantContext } from "@/modules/tenant/rules";
import {
  LATE,
  addDays,
  changeTable,
  dueItemsTable,
  dueTable,
  filterWords,
  owingTable,
  owingTotals,
  pickCustomers,
  picksCustomers,
  type BalanceFilter,
  type CustomerBalance,
  type DueItem,
  type LinkedTable,
  type OwingTotals,
} from "./balance-rules";
import { requireRecoveryAccess } from "./queries";

// The balance summary's reads, for whoever may read recovery and within their branches: the three
// functions of drizzle/0055_balance_summary.sql ask who is reading for themselves. The names,
// phones and cities are read through the tables' own policies.

const d = (value: string | null | undefined) => new Decimal(value ?? "0");

/** The most rows of invoices the screen lists at once; the files hold them all. */
const SCREEN_ROWS = 1000;

/** The sales team is told to whoever reads sales: a recovery officer does not, and sees no salesperson. */
export const seesSalesPeople = (ctx: TenantContext): boolean => can(ctx.role, "sales.read");

/** What a member may ask for: a branch that is not theirs, and a salesperson for one who does not see the sales team, are dropped. */
export function allowedFilter(ctx: TenantContext, filter: BalanceFilter): BalanceFilter {
  return {
    ...filter,
    branchId: filter.branchId !== null && !seesBranch(ctx.branchIds, filter.branchId) ? null : filter.branchId,
    personId: seesSalesPeople(ctx) ? filter.personId : null,
  };
}

/**
 * Reads several questions in ONE statement, so that they all see the books at the same moment: asked
 * one after the other, a receipt posted in between would show as a difference from the books. Every
 * amount and date is asked for as text, and comes back as it was.
 */
async function readTogether<T extends Record<string, unknown>>(tx: Tx, questions: { [K in keyof T]: SQL }): Promise<{ [K in keyof T]: T[K][] }> {
  const columns = Object.entries(questions).map(([name, question]) => sql`(select coalesce(json_agg(q), '[]'::json) from (${question as SQL}) q) as ${sql.identifier(name)}`);
  const [row] = await tx.execute<Record<string, unknown>>(sql`select ${sql.join(columns, sql`, `)}`);
  return row as { [K in keyof T]: T[K][] };
}

/** The city of each customer: the one on their main address, or none. */
const mainCities = (ctx: TenantContext): SQL => sql`
  select distinct on (a.customer_id) a.customer_id, nullif(btrim(a.city), '') as city from public.party_addresses a
  where a.tenant_id = ${ctx.tenantId} and a.customer_id is not null
  order by a.customer_id, a.is_primary desc, a.created_at`;

type BalanceRow = { customer_id: string; code: string | null; name: string; phone: string | null; city: string | null; receivable: string; advances: string; unpaid: string; late: string; paid_on: string | null; paid: string | null; salesperson_id: string | null };

/**
 * Every customer with anything in the books by a day, with what they owed at its end. What is still
 * to pay on their invoices is read only where it is asked for: it is a pass of its own over them.
 */
function askBalances(ctx: TenantContext, on: string, branchId: string | null, withUnpaid: boolean, team: readonly SalesPerson[]): SQL {
  // Someone from the accounts or the warehouse who wrote a sale is its salesperson only where one was credited to them.
  const office = sql`${`{${team.filter(worksElsewhere).map((person) => person.id).join(",")}}`}::uuid[]`;
  const open = withUnpaid
    ? sql`select r.customer_id, sum(r.total - r.settled) as unpaid, coalesce(sum(r.total - r.settled) filter (where r.due_date < ${on}::date), 0) as late
      from app.receivables_open_as_at(${on}::date, ${branchId}::uuid) r where r.total > r.settled group by r.customer_id`
    : sql`select null::uuid as customer_id, 0::numeric as unpaid, 0::numeric as late where false`;
  return sql`
    with held as materialized (select * from app.customer_balances_as_at(${on}::date, ${branchId}::uuid)),
    open as materialized (${open}),
    phones as materialized (
      select distinct on (t.customer_id) t.customer_id, btrim(t.phone) as phone from public.contacts t
      where t.tenant_id = ${ctx.tenantId} and t.customer_id is not null and btrim(coalesce(t.phone, '')) <> ''
      order by t.customer_id, t.is_primary desc, t.created_at),
    cities as materialized (${mainCities(ctx)})
    select c.id as customer_id, c.code, c.name, p.phone, y.city, h.receivable::text, h.advances::text,
      coalesce(o.unpaid, 0)::text as unpaid, coalesce(o.late, 0)::text as late, h.paid_on::text, h.paid::text,
      case when h.salesperson_id <> all (${office}) or exists (
        select 1 from public.sales_documents d join public.sales_line_salespeople s on s.tenant_id = d.tenant_id and s.document_id = d.id
        where d.tenant_id = ${ctx.tenantId} and d.customer_id = h.customer_id and d.kind = 'invoice' and s.user_id = h.salesperson_id)
      then h.salesperson_id end as salesperson_id
    from held h
    join public.customers c on c.tenant_id = ${ctx.tenantId} and c.id = h.customer_id
    left join open o on o.customer_id = h.customer_id
    left join phones p on p.customer_id = h.customer_id
    left join cities y on y.customer_id = h.customer_id`;
}

/** By code and name, those a sale can be credited to today. */
const offeredOf = (team: readonly SalesPerson[]) => team.filter((person) => person.offered).map((person) => ({ id: person.id, name: personLabel(person) }));

function balancesOf(rows: readonly BalanceRow[], team: readonly SalesPerson[]): CustomerBalance[] {
  const people = new Map(offeredOf(team).map((person) => [person.id, person]));
  return rows.map((row) => ({
    customerId: row.customer_id,
    code: row.code,
    name: row.name,
    phone: row.phone,
    city: row.city,
    // Whoever has left is not a salesperson the customer has today.
    person: row.salesperson_id === null ? null : (people.get(canonicalId(team, row.salesperson_id)) ?? null),
    receivable: d(row.receivable),
    advances: d(row.advances),
    unpaid: d(row.unpaid),
    late: d(row.late),
    paidOn: row.paid_on,
    paid: row.paid === null ? null : d(row.paid),
  }));
}

type BooksRow = { receivable: string; advances: string };

/**
 * What the two customer accounts hold in the books at the end of a day, whoever the lines name: the
 * figure the trial balance shows, read as the balance before the next day.
 */
const askBooks = (ctx: TenantContext, on: string): SQL => sql`
  select coalesce(sum(t.before) filter (where a.control_type = 'ar'), 0)::text as receivable,
    coalesce(-sum(t.before) filter (where a.control_type = 'customer_advances'), 0)::text as advances
  from app.ledger_totals(${addDays(on, 1)}::date, ${on}::date, null, '{ar,customer_advances}'::text[]) t
  join public.accounts a on a.tenant_id = ${ctx.tenantId} and a.id = t.account_id
  where a.control_type in ('ar', 'customer_advances')`;

/** Asks nothing: for a part that this reader or this filter has no use for. */
const NOTHING = sql`select null where false`;

type ChangeRead = { period: string | null; kind: string; amount: string };
const askChanges = (filter: BalanceFilter, only: SQL): SQL => sql`
  select period::text, kind, amount::text from app.customer_balance_changes(${filter.from}::date, ${filter.to}::date, ${filter.by}, ${filter.branchId}::uuid, ${only})`;

type DueGroupRow = { key: string | null; invoices: number; unpaid: string; id: null };
type DueItemRow = { key: string; customer_id: string; kind: string; id: string; number: string | null; document_date: string; due_date: string; total: string; unpaid: string };
type DueRow = DueGroupRow | DueItemRow;

/**
 * The open invoices of a day, in one pass: added up by when they fall due (LATE, or the day or the
 * month), and those of the opened date one by one. What stood against invoices beyond what they came
 * to is a group with no key.
 */
function askDue(filter: BalanceFilter, only: SQL): SQL {
  const bucket = sql`case when r.due_date < ${filter.on}::date then ${LATE} else to_char(r.due_date, ${filter.by === "month" ? "YYYY-MM" : "YYYY-MM-DD"}) end`;
  return sql`
    with open as materialized (
      select r.*, r.total - r.settled as unpaid, case when r.settled > r.total then null else ${bucket} end as key
      from app.receivables_open_as_at(${filter.on}::date, ${filter.branchId}::uuid) r
      where (${only} is null or r.customer_id = any (${only})))
    select o.key, count(*)::int as invoices, sum(o.unpaid)::text as unpaid, null::uuid as customer_id, null::text as kind, null::uuid as id, null::text as number,
      null::text as document_date, null::text as due_date, null::text as total
    from open o group by o.key
    union all
    select o.key, null, o.unpaid::text, o.customer_id, o.kind, o.id, o.number, o.document_date::text, o.due_date::text, o.total::text
    from open o where o.key = ${filter.open}`;
}

export type BalanceSummary = {
  main: LinkedTable;
  /** The invoices behind the day or the month that is open in "What is due". */
  detail: LinkedTable | null;
  /** The headline of "Who owes you"; null in the other parts. */
  totals: OwingTotals | null;
  /** Only some branches are counted: their invoices, with no money paid ahead. */
  ofBranch: boolean;
  cities: string[];
  people: { id: string; name: string }[];
};

/**
 * One part of the balance summary, as the filter has it, with what the filters offer: the cities of
 * the company's customers and the sales team. `whole` lists every invoice, for a file and the
 * printed page.
 */
export async function getBalanceSummary(ctx: TenantContext, asked: BalanceFilter, options: { whole: boolean } = { whole: false }): Promise<BalanceSummary> {
  requireRecoveryAccess(ctx);
  const filter = allowedFilter(ctx, asked);
  const on = filter.view === "change" ? filter.to : filter.on;
  const picked = picksCustomers(filter);
  const ofBranch = filter.branchId !== null || ctx.branchIds !== null;
  return withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const team = seesSalesPeople(ctx) ? await selectSalesTeam(tx) : [];
    const people = offeredOf(team);
    const about = await readTogether<{ cities: { city: string }; branch: { name: string }; ahead: { invoices: number; amount: string } }>(tx, {
      cities: sql`select distinct on (lower(y.city)) y.city from (${mainCities(ctx)}) y where y.city is not null order by lower(y.city), y.city desc`,
      branch: filter.branchId === null ? NOTHING : sql`select name from public.branches where tenant_id = ${ctx.tenantId} and id = ${filter.branchId}::uuid`,
      // Invoices dated ahead: said only of today, and of everyone, since nobody can be picked by an invoice that is not owed yet.
      ahead: picked || on !== todayIso(new Date()) ? NOTHING : sql`select invoices, amount::text from app.invoices_dated_after(${on}::date, ${filter.branchId}::uuid) where invoices > 0`,
    });
    const words = filterWords(filter, {
      person: filter.personId === null ? null : (people.find((person) => person.id === filter.personId)?.name ?? null),
      branch: about.branch[0]?.name ?? null,
      ownBranches: ctx.branchIds !== null,
    });
    const offered = { cities: about.cities.map((row) => row.city), people };

    // Where customers are picked, they are read first, and what follows is asked of them alone. Otherwise
    // everything is one statement, with the books beside it for those who read them.
    const balances = askBalances(ctx, on, filter.branchId, filter.view === "owing", team);
    const chosen = picked ? pickCustomers(balancesOf((await readTogether<{ balances: BalanceRow }>(tx, { balances })).balances, team), filter) : null;
    const only = chosen === null ? sql`null::uuid[]` : sql`${`{${chosen.map((row) => row.customerId).join(",")}}`}::uuid[]`;
    const read = await readTogether<{ balances: BalanceRow; changes: ChangeRead; due: DueRow; books: BooksRow }>(tx, {
      // How the total changed is read by day, and needs no customer one by one.
      balances: chosen !== null || filter.view === "change" ? NOTHING : balances,
      changes: filter.view === "change" ? askChanges(filter, only) : NOTHING,
      due: filter.view === "due" ? askDue(filter, only) : NOTHING,
      books: can(ctx.role, "report.read") && !ofBranch && !picked ? askBooks(ctx, on) : NOTHING,
    });
    const rows = chosen ?? balancesOf(read.balances, team);
    const told = {
      words,
      branch: ofBranch,
      books: read.books.length === 0 ? null : { receivable: d(read.books[0].receivable), advances: d(read.books[0].advances) },
      datedAhead: about.ahead.length === 0 ? null : { invoices: about.ahead[0].invoices, amount: d(about.ahead[0].amount) },
    };

    if (filter.view === "owing") {
      return { main: owingTable(rows, filter.on, { ...told, withPerson: seesSalesPeople(ctx) }), detail: null, totals: owingTotals(rows), ofBranch, ...offered };
    }
    if (filter.view === "change") {
      const before = d(read.changes.find((change) => change.period === null)?.amount);
      const changes = read.changes.flatMap((change) => (change.period === null ? [] : [{ period: change.period, kind: change.kind, amount: d(change.amount) }]));
      return { main: changeTable(before, changes, filter, told), detail: null, totals: null, ofBranch, ...offered };
    }
    const groups = read.due.filter((row): row is DueGroupRow => row.id === null);
    const items = read.due.filter((row): row is DueItemRow => row.id !== null);
    const known = new Map(rows.map((row) => [row.customerId, row]));
    const over = d(groups.find((group) => group.key === null)?.unpaid).neg();
    const advances = rows.reduce((total, row) => total.plus(row.advances), new Decimal(0));
    return {
      main: dueTable(groups.flatMap((group) => (group.key === null ? [] : [{ key: group.key, invoices: group.invoices, amount: d(group.unpaid) }])), { advances, over }, filter, told),
      detail:
        filter.open === null
          ? null
          : dueItemsTable(
              items.map((item): DueItem => {
                const customer = known.get(item.customer_id);
                return { customerId: item.customer_id, code: customer?.code ?? null, customer: customer?.name ?? "", phone: customer?.phone ?? null, kind: item.kind === "opening" ? "opening" : "invoice", id: item.id, number: item.number, date: item.document_date, dueDate: item.due_date, total: d(item.total), unpaid: d(item.unpaid) };
              }),
              filter.open,
              filter,
              words,
              options.whole ? null : SCREEN_ROWS,
            ),
      totals: null,
      ofBranch,
      ...offered,
    };
  });
}
