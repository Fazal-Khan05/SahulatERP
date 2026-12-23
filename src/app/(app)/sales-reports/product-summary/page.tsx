import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Field } from "@/components/field";
import { PageLoading } from "@/components/page-loading";
import { Card, PageHead } from "@/components/page-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { requireTenant } from "@/lib/auth/session";
import { getProductSummary, listProductSales } from "@/modules/product-summary/queries";
import { CUTS, PRODUCT_SUMMARY, SORTS, VIEWS, barsOf, buyersTable, listFilterQuery, periodsTable, productsTable, usualPeriod, type Cut, type ListFilter, type ProductFilter, type Sort, type View } from "@/modules/product-summary/rules";
import { SALES_REPORT_PERMISSION } from "@/modules/sales-reports/rules";
import { listBranches } from "@/modules/tenant/queries";
import { can, seesBranch, type TenantContext } from "@/modules/tenant/rules";
import { ReportTableView } from "../../reports/_parts/report-table";
import { NetChart } from "./_parts/chart";
import { loadProductAsked, type Asked, type Dates } from "./_parts/load";
import { ProductPicker } from "./_parts/product-picker";

export const metadata: Metadata = { title: PRODUCT_SUMMARY };

export default function ProductSummaryPage({ searchParams }: PageProps<"/sales-reports/product-summary">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <ProductSummaryScreen searchParams={searchParams} />
    </Suspense>
  );
}

const PATH = "/sales-reports/product-summary";
const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
const ABOUT = "How much of a product was sold, and who bought it: at the counter or as a bulk order.";

type Branch = { id: string; name: string };
type Query = Asked["query"];

async function ProductSummaryScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  const refused = !session.modules.sales ? "Sales is switched off for this company." : !can(session.role, SALES_REPORT_PERMISSION) ? "Only an owner, an accountant, an auditor or the sales manager can see the sales reports." : null;
  if (refused) {
    return (
      <>
        <PageHead title={PRODUCT_SUMMARY} />
        <p className="text-muted-foreground">{refused}</p>
      </>
    );
  }
  const [asked, branches] = await Promise.all([loadProductAsked(session, await searchParams), listBranches(session)]);
  const mine = branches.filter((branch) => seesBranch(session.branchIds, branch.id));
  return asked.product ? <OneProduct session={session} filter={asked.product} dates={asked.dates} branches={mine} query={asked.query} /> : <AllProducts session={session} filter={asked.list} dates={asked.dates} branches={mine} query={asked.query} />;
}

function Crumbs({ children }: { children?: React.ReactNode }) {
  const link = "text-muted-foreground underline-offset-4 hover:underline";
  return (
    <p className="mb-2 flex gap-2 text-sm">
      <Link href="/reports" className={link}>
        Reports
      </Link>
      {children ? (
        <>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <Link href={PATH} className={link}>
            {children}
          </Link>
        </>
      ) : null}
    </p>
  );
}

function BranchChoice({ session, branches, value }: { session: TenantContext; branches: Branch[]; value: string | null }) {
  if (branches.length < 2) return null;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="branch">Branch</Label>
      <select id="branch" name="branch" defaultValue={value ?? ""} className={SELECT}>
        <option value="">{session.branchIds === null ? "Whole company" : "All my branches"}</option>
        {branches.map((branch) => (
          <option key={branch.id} value={branch.id}>
            {branch.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** One of a few ways to look at the same thing, each an address of its own. */
function Switch<T extends string>({ label, options, chosen, href }: { label: string; options: [T, string][]; chosen: T; href: (option: T) => string }) {
  return (
    <nav aria-label={label} className="flex w-fit gap-1 rounded-xl bg-muted p-1 text-sm font-semibold">
      {options.map(([option, name]) => (
        <Link key={option} href={href(option)} scroll={false} aria-current={option === chosen ? "true" : undefined} className={`rounded-lg px-3 py-1.5 whitespace-nowrap ${option === chosen ? "bg-card text-ink shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
          {name}
        </Link>
      ))}
    </nav>
  );
}

function Downloads({ query, part }: { query: Query; part: string }) {
  return (
    <>
      <a href={`${PATH}/export?${query({ part, format: "xlsx" })}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
        Download Excel
      </a>
      <a href={`${PATH}/export?${query({ part, format: "csv" })}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
        Download CSV
      </a>
    </>
  );
}

const PrintLink = ({ query }: { query: Query }) => (
  <Link href={`/print/sales-reports/product-summary?${query()}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
    Print
  </Link>
);

// ── All products ────────────────────────────────────────────────────────────────────────────────

async function AllProducts({ session, filter, dates, branches, query }: { session: TenantContext; filter: ListFilter; dates: Dates; branches: Branch[]; query: Query }) {
  const { rows, more } = await listProductSales(session, filter, dates);
  const table = productsTable(rows, more, dates, "page");
  const branch = filter.branchId ? `branch=${filter.branchId}` : "";
  // A heading sorts by its column: names from the start, quantities from the most; pressed again, the other way round.
  const sortBy = (sort: Sort) => {
    const natural = sort !== "code" && sort !== "name";
    return listFilterQuery({ ...filter, sort, descending: sort === filter.sort ? !filter.descending : natural });
  };
  return (
    <>
      <Crumbs />
      <PageHead title={PRODUCT_SUMMARY} sub={ABOUT} />
      <div className="flex max-w-6xl flex-col gap-5">
        <Card className="z-10">
          <div className="flex flex-wrap items-end gap-3">
            <ProductPicker label="Find a product" query={branch} />
            {branches.length > 1 ? (
              <form method="get" className="flex items-end gap-3">
                <input type="hidden" name="sort" value={filter.sort} />
                <input type="hidden" name="order" value={filter.descending ? "desc" : "asc"} />
                <BranchChoice session={session} branches={branches} value={filter.branchId} />
                <Button type="submit">Show</Button>
              </form>
            ) : null}
          </div>
        </Card>
        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" data-testid="report-period">
              {table.period}
            </p>
            <div className="flex flex-wrap gap-2">
              <Downloads query={query} part="products" />
              <PrintLink query={query} />
            </div>
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="text-muted-foreground">Sort by</span>
            {(Object.entries(SORTS) as [Sort, string][]).map(([sort, name]) => (
              <Link key={sort} href={`${PATH}?${sortBy(sort)}`} scroll={false} aria-current={sort === filter.sort ? "true" : undefined} className={sort === filter.sort ? "font-semibold text-ink" : "text-muted-foreground underline-offset-4 hover:underline"}>
                {name}
                {sort === filter.sort ? (
                  <>
                    <span aria-hidden="true">{filter.descending ? " ↓" : " ↑"}</span>
                    <span className="sr-only">{filter.descending ? ", highest first" : ", lowest first"}</span>
                  </>
                ) : null}
              </Link>
            ))}
          </div>
          {rows.length === 0 ? <p className="text-muted-foreground">No products yet.</p> : <ReportTableView table={table} links={{ column: 0, hrefs: rows.map((row) => `${PATH}?item=${row.id}${branch ? `&${branch}` : ""}`) }} />}
        </Card>
      </div>
    </>
  );
}

// ── One product ─────────────────────────────────────────────────────────────────────────────────

async function OneProduct({ session, filter, dates, branches, query }: { session: TenantContext; filter: ProductFilter; dates: Dates; branches: Branch[]; query: Query }) {
  const summary = await getProductSummary(session, filter, dates.yearStart);
  if (!summary) notFound();
  const { product, buyers } = summary;
  const sold = periodsTable(summary, "page");
  const bought = buyersTable(summary, "page");
  const bars = barsOf(summary);
  const cuts = (Object.entries(CUTS) as [Cut, { label: string }][]).map(([cut, { label }]): [Cut, string] => [cut, label]);
  return (
    <>
      <Crumbs>All products</Crumbs>
      <PageHead title={product.name} sub={`${PRODUCT_SUMMARY} of ${product.code}, counted in ${product.unit}.`} />
      <div className="flex max-w-6xl flex-col gap-5">
        <Card className="z-10">
          <div className="flex flex-col gap-4">
            {/* Another way to cut the period starts from that way's own usual dates. */}
            <Switch label="Cut up" options={cuts} chosen={filter.by} href={(by) => `${PATH}?${query({ by, ...usualPeriod(by, dates) })}`} />
            <div className="flex flex-wrap items-end gap-3">
              {/* A plain form: what was asked for travels in the address, so it can be bookmarked, printed and downloaded as shown. */}
              <form key={query()} method="get" className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="item" value={filter.itemId} />
                <input type="hidden" name="by" value={filter.by} />
                <input type="hidden" name="view" value={filter.view} />
                <Field label="From" name="from" type="date" defaultValue={filter.from} required />
                <Field label="To" name="to" type="date" defaultValue={filter.to} required />
                <BranchChoice session={session} branches={branches} value={filter.branchId} />
                <Button type="submit">Show</Button>
              </form>
              <ProductPicker key={filter.itemId} label="Another product" query={new URLSearchParams({ by: filter.by, view: filter.view, from: filter.from, to: filter.to, ...(filter.branchId ? { branch: filter.branchId } : {}) }).toString()} />
            </div>
          </div>
        </Card>

        <Card title="How much was sold">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" data-testid="report-period">
              {sold.period}
            </p>
            <div className="flex flex-wrap gap-2">
              <Downloads query={query} part="sold" />
              <PrintLink query={query} />
            </div>
          </div>
          {bars ? <NetChart bars={bars} unit={product.unit} title={`Net quantity sold (${product.unit})`} /> : <p className="mb-4 text-sm text-muted-foreground">The period is too long for a chart. Choose a shorter one, or Monthly.</p>}
          <ReportTableView table={sold} />
        </Card>

        <Card title="Who bought it">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <Switch label="Show buyers" options={Object.entries(VIEWS) as [View, string][]} chosen={filter.view} href={(view) => `${PATH}?${query({ view })}`} />
            <div className="flex flex-wrap gap-2">
              <Downloads query={query} part="buyers" />
            </div>
          </div>
          <ReportTableView table={bought} links={buyers.view === "sales" ? { column: 1, hrefs: buyers.rows.map((row) => `/sales/${row.documentId}`) } : undefined} />
        </Card>
      </div>
    </>
  );
}
