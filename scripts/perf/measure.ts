import { writeFileSync } from "node:fs";
import { UserError } from "@/lib/errors";
import { getAlertLines } from "@/modules/alerts/queries";
import { listWriteOffs } from "@/modules/bad-debts/queries";
import { listBranchTransfers } from "@/modules/branch-transfers/queries";
import { listExpenses as listCashExpenses, listTransfers as listCashTransfers } from "@/modules/cash-bank/queries";
import { listRefunds as listCustomerRefunds } from "@/modules/customer-refunds/queries";
import { listDailyExpenses } from "@/modules/daily-expenses/queries";
import { listAllPurchases, listAllSales } from "@/modules/document-lists/queries";
import { listMoneyInOut } from "@/modules/money-in-out/queries";
import { listRuns } from "@/modules/payroll-runs/queries";
import { getProductSummary, listProductSales } from "@/modules/product-summary/queries";
import { readListFilter, readProductFilter } from "@/modules/product-summary/rules";
import { getSalesReport } from "@/modules/sales-reports/queries";
import { SALES_REPORTS, type SalesReportKey } from "@/modules/sales-reports/rules";
import { getCompanySetup } from "@/modules/setup/queries";
import { listLoans } from "@/modules/staff-loans/queries";
import { listRefunds as listSupplierRefunds } from "@/modules/supplier-refunds/queries";
import { listOtherTaxUnpaid } from "@/modules/tax-paid-over/queries";
import { closeDb } from "@/db";
import { listPlans } from "@/modules/commissions/queries";
import { getEarned, listPayments as listCommissionPayments } from "@/modules/commission-ledger/queries";
import { getCommissionStatement, listStatements } from "@/modules/commission-statements/queries";
import { listItemChoices, listStockAdjustments, listStockCounts, listStockOnHand, listStockTransfers } from "@/modules/inventory/queries";
import { listItems } from "@/modules/items/queries";
import { listManualJournals } from "@/modules/manual-journals/queries";
import { listParties } from "@/modules/parties/queries";
import { listEmployees } from "@/modules/payroll/queries";
import { listPriceLists } from "@/modules/prices/queries";
import { getPurchaseReport, listPurchaseReportChoices } from "@/modules/purchase-reports/queries";
import { getGrni, getOrderChoices, listOrders, listOrdersToReceive, listReceipts as listGoodsReceipts } from "@/modules/purchasing/queries";
import { findCustomers, listCheques, listReceipts } from "@/modules/receipts/queries";
import { getBalanceSummary } from "@/modules/recovery/balance-queries";
import { LATE, NONE, readBalanceFilter } from "@/modules/recovery/balance-rules";
import { SCREEN_LIMIT, getPaymentsReceived } from "@/modules/payments-received/queries";
import { getCustomerRecovery, getCustomerStatement, listCustomerAgeing, listFollowUpsDue, listPromises, listRecoveryMarks } from "@/modules/recovery/queries";
import { getBalanceSheet, getCashFlow, getGeneralLedger, getOwnerFigures, getProfitAndLoss, getTrialBalance, LEDGER_FILE, listLedgerAccounts } from "@/modules/reports/queries";
import { getCustomerCredit, getSalesDocument, listOrdersOnHold, listOrdersToDeliver, listSalesDocuments, searchCustomers, searchItems } from "@/modules/sales/queries";
import { listShipments } from "@/modules/shipments/queries";
import { getStockReport, listStockReportChoices } from "@/modules/stock-reports/queries";
import { listBills } from "@/modules/supplier-bills/queries";
import { getWithholdingPosition, listPayments } from "@/modules/supplier-payments/queries";
import { listReturns } from "@/modules/supplier-returns/queries";
import { listActivity, listSignIns, loadWorkspace } from "@/modules/tenant/queries";
import { MODULES, resolveModules, type TenantContext } from "@/modules/tenant/rules";
import { adminSql } from "../../tests/support/admin-db";
import { assertSafeDatabase, PERF_COMPANY } from "./seed";

// Times every list and every report of the performance company (Step 50, extended by the speed
// check), each through the app's own query, as three members: the owner, an accountant, and an
// accountant limited to the Karachi branch (the last two are added by `npm run perf:extras`; without
// them only the owner is timed). `npm run perf:measure`, against the local database that
// `npm run perf:seed` filled. The bar is 3 seconds (PERF_LIMIT_MS), and 1.5 for Home; anything over
// it is marked, and the run fails if PERF_ENFORCE=1. Where PERF_REPORT names a file, the table is
// written there as Markdown; where PERF_JSON names one, every timing is written there too.

export const LIMIT_MS = Number(process.env.PERF_LIMIT_MS ?? 3000);
const HOME_LIMIT_MS = LIMIT_MS / 2;
type Member = "owner" | "accountant" | "branch";
const MEMBERS: Member[] = ["owner", "accountant", "branch"];
type Took = { best: number; worst: number; rows: number | null } | { refused: string } | { failed: string };
type Timing = { area: string; name: string; limit: number; by: Partial<Record<Member, Took>> };

const sizeOf = (value: unknown): number | null => {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    const rows = (value as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows.length;
  }
  return null;
};
// The app's own refusals of a member who may not see something, as against a query that broke.
const isRefusal = (error: unknown) => error instanceof UserError;

export async function measurePerf(): Promise<string[]> {
  assertSafeDatabase();
  const sql = adminSql();
  const timings: Timing[] = [];
  try {
    const [tenant] = await sql<{ id: string; created_by: string }[]>`select id, created_by from public.tenants where name = ${PERF_COMPANY}`;
    if (!tenant) throw new Error("There is no performance company. Run npm run perf:seed first.");
    const owner: TenantContext = { userId: tenant.created_by, email: "owner@perf.sahulaterp.test", tenantId: tenant.id, tenantName: PERF_COMPANY, role: "owner", branchIds: null };
    const accountants = await sql<{ user_id: string; branch_ids: string[] | null }[]>`select user_id, branch_ids from public.memberships where tenant_id = ${tenant.id} and role = 'accountant' order by branch_ids nulls first`;
    const asked = (process.env.PERF_AS ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    const members: Partial<Record<Member, TenantContext>> = { owner };
    const all = accountants.find((row) => row.branch_ids === null);
    const branch = accountants.find((row) => row.branch_ids !== null && row.branch_ids.length === 1);
    if (all) members.accountant = { ...owner, userId: all.user_id, email: "accountant@perf.sahulaterp.test", role: "accountant" };
    if (branch) members.branch = { ...owner, userId: branch.user_id, email: "branch@perf.sahulaterp.test", role: "accountant", branchIds: branch.branch_ids };
    const timed = MEMBERS.filter((member) => members[member] && (asked.length === 0 || asked.includes(member)));

    const one = async (query: ReturnType<typeof sql>) => ((await query) as unknown as { id: string }[])[0]?.id ?? "";
    // The busiest of each, so that the pages of one customer, item or supplier are timed at their worst.
    const customer = await one(sql`select customer_id as id from public.sales_documents where tenant_id = ${tenant.id} and kind = 'invoice' group by 1 order by count(*) desc limit 1`);
    const item = await one(sql`select item_id as id from public.stock_moves where tenant_id = ${tenant.id} group by 1 order by count(*) desc limit 1`);
    const supplier = await one(sql`select supplier_id as id from public.supplier_bills where tenant_id = ${tenant.id} group by 1 order by count(*) desc limit 1`);
    const seller = await one(sql`select user_id as id from public.commission_accruals where tenant_id = ${tenant.id} group by 1 order by count(*) desc limit 1`);
    const invoice = await one(sql`select id from public.sales_documents where tenant_id = ${tenant.id} and kind = 'invoice' and status = 'submitted' order by document_date desc, created_at desc limit 1`);
    const receivables = await one(sql`select id from public.accounts where tenant_id = ${tenant.id} and control_type = 'ar' and not is_group limit 1`);
    const [{ last }] = await sql<{ last: string }[]>`select max(journal_date)::text as last from public.journals where tenant_id = ${tenant.id}`;
    const [{ first }] = await sql<{ first: string }[]>`select min(journal_date)::text as first from public.journals where tenant_id = ${tenant.id}`;
    const today = last;
    // "The month" is the thirty days up to the last day posted, so that it is a month's trading whatever day that is.
    const month = { from: new Date(Date.parse(last) - 29 * 86_400_000).toISOString().slice(0, 10), to: last };
    const year = { from: first, to: last };
    const modules = resolveModules(Object.fromEntries(MODULES.map((key) => [key, true])));

    // PERF_ONLY="item-profit,aged" times only what has one of those words in its name.
    const only = (process.env.PERF_ONLY ?? "").toLowerCase().split(",").map((part) => part.trim()).filter(Boolean);
    const time = async (area: string, name: string, run: (ctx: TenantContext) => Promise<unknown>) => {
      if (only.length > 0 && !only.some((part) => `${area}, ${name}`.toLowerCase().includes(part))) return;
      const timing: Timing = { area, name, limit: area === "Home" ? HOME_LIMIT_MS : LIMIT_MS, by: {} };
      for (const member of timed) {
        const took: number[] = [];
        let rows: number | null = null;
        try {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const started = performance.now();
            rows = sizeOf(await run(members[member]!));
            took.push(performance.now() - started);
            // What takes this long once is not worth waiting for twice more.
            if (took[0] > 20_000) break;
          }
          timing.by[member] = { best: Math.min(...took), worst: Math.max(...took), rows };
        } catch (error) {
          const cause = (error as { cause?: { message?: string } }).cause?.message;
          const message = (cause ?? (error instanceof Error ? error.message : String(error))).slice(0, 160);
          timing.by[member] = isRefusal(error) ? { refused: message } : { failed: message };
        }
      }
      timings.push(timing);
    };
    const ledger = (period: { from: string; to: string }, accountId: string | null = null) => ({ ...period, branchId: null, accountId });
    const stock = (period: { from: string; to: string }, itemId: string | null = null) => ({ ...period, branchId: null, warehouseId: null, itemId });
    const buying = (period: { from: string; to: string }, supplierId: string | null = null) => ({ ...period, branchId: null, supplierId });

    // ── The frame of every page, and Home ─────────────────────────────────────────────────────
    await time("Every page", "the company, its name and switches", (ctx) => loadWorkspace(ctx.userId, ctx.tenantId));
    // Home as the page asks: the workspace, the company's set-up, then the owner's figures and
    // what needs attention side by side.
    await time("Home", "the whole page", async (ctx) => {
      await loadWorkspace(ctx.userId, ctx.tenantId);
      await getCompanySetup(ctx);
      await Promise.all([ctx.role === "owner" ? getOwnerFigures(ctx, ledger(month)) : null, getAlertLines(ctx, modules, today)]);
    });
    await time("Home", "the owner's figures, month to date", (ctx) => getOwnerFigures(ctx, ledger(month)));
    await time("Home", "needs attention, every line", (ctx) => getAlertLines(ctx, modules, today));
    await time("Home", "needs attention: orders on hold", (ctx) => listOrdersOnHold(ctx));
    await time("Home", "needs attention: cheques", (ctx) => listCheques(ctx));

    // ── The All lists ─────────────────────────────────────────────────────────────────────────
    await time("All lists", "sales", (ctx) => listAllSales(ctx));
    await time("All lists", "sales, searching a customer's name", (ctx) => listAllSales(ctx, "Customer 12"));
    await time("All lists", "purchases", (ctx) => listAllPurchases(ctx));
    await time("All lists", "purchases, searching", (ctx) => listAllPurchases(ctx, "Supplier 1"));

    // ── Selling ───────────────────────────────────────────────────────────────────────────────
    for (const kind of ["quotation", "order", "delivery", "invoice", "credit_note"] as const) await time("Sales", `list: ${kind}`, (ctx) => listSalesDocuments(ctx, { kind }));
    await time("Sales", "list: invoices, searching a customer's name", (ctx) => listSalesDocuments(ctx, { kind: "invoice", search: "Customer 12" }));
    await time("Sales", "list: invoices, searching a number", (ctx) => listSalesDocuments(ctx, { kind: "invoice", search: "SI-" }));
    await time("Sales", "list: invoices, searching what nobody has", (ctx) => listSalesDocuments(ctx, { kind: "invoice", search: "zzzz" }));
    await time("Sales", "orders to deliver", (ctx) => listOrdersToDeliver(ctx));
    await time("Sales", "one invoice", (ctx) => getSalesDocument(ctx, invoice));
    await time("Sales", "picker: customers", (ctx) => searchCustomers(ctx, "trad"));
    await time("Sales", "picker: items", (ctx) => searchItems(ctx, "part 1"));
    await time("Sales", "a customer's credit", (ctx) => getCustomerCredit(ctx, customer));
    await time("Customers", "list", (ctx) => listParties(ctx, "customer", {}));
    await time("Customers", "list, searching", (ctx) => listParties(ctx, "customer", { search: "traders" }));
    await time("Suppliers", "list", (ctx) => listParties(ctx, "supplier", {}));
    await time("Items", "list", (ctx) => listItems(ctx, {}));
    await time("Items", "list, searching", (ctx) => listItems(ctx, { search: "part 2" }));
    await time("Price lists", "list", (ctx) => listPriceLists(ctx));

    // ── Sales analysis ────────────────────────────────────────────────────────────────────────
    for (const report of Object.keys(SALES_REPORTS) as SalesReportKey[]) {
      await time("Sales reports", `${report}, the month`, (ctx) => getSalesReport(ctx, report, { ...month, branchId: null }));
      await time("Sales reports", `${report}, the year`, (ctx) => getSalesReport(ctx, report, { ...year, branchId: null }));
    }

    // ── The product summary: every product, and the most sold one each way it is shown ────────
    const dates = { yearStart: first, today };
    for (const [by, period] of [["daily", month], ["monthly", year], ["yearly", year]] as const) {
      for (const view of ["sales", "customers"]) await time("Product summary", `one product, ${by}, ${view}`, (ctx) => getProductSummary(ctx, readProductFilter({ item, by, view, ...period }, dates)!, first));
    }
    await time("Product summary", "one product, the year, as a file", (ctx) => getProductSummary(ctx, readProductFilter({ item, by: "daily", ...year }, dates)!, first, null));
    await time("Product summary", "every product", (ctx) => listProductSales(ctx, readListFilter({}), dates));

    // ── Money in, and recovery ────────────────────────────────────────────────────────────────
    await time("Receipts", "list", (ctx) => listReceipts(ctx));
    await time("Receipts", "cheques, all", (ctx) => listCheques(ctx, true));
    const received = { branchId: null, method: null, search: "", open: null };
    await time("Receipts", "payments received by day, the month", async (ctx) => (await getPaymentsReceived(ctx, { ...received, ...month, view: "day" }, SCREEN_LIMIT)).table);
    for (const view of ["month", "year", "customer"] as const) await time("Receipts", `payments received by ${view}, the year`, async (ctx) => (await getPaymentsReceived(ctx, { ...received, ...year, view }, SCREEN_LIMIT)).table);
    await time("Receipts", "payments received, one year opened", async (ctx) => (await getPaymentsReceived(ctx, { ...received, ...year, view: "year", open: "2026-07-01" }, SCREEN_LIMIT)).table);
    await time("Receipts", "payments received by customer, searching", async (ctx) => (await getPaymentsReceived(ctx, { ...received, ...year, view: "customer", search: "trad" }, SCREEN_LIMIT)).table);
    await time("Receipts", "picker: customers", (ctx) => findCustomers(ctx, "trad"));
    await time("Receipts", "refunds to customers", (ctx) => listCustomerRefunds(ctx));
    await time("Receipts", "bad debts written off", (ctx) => listWriteOffs(ctx));
    await time("Recovery", "aged receivables", (ctx) => listCustomerAgeing(ctx, today));
    await time("Recovery", "follow-up marks", (ctx) => listRecoveryMarks(ctx, today));
    await time("Recovery", "follow-ups due", (ctx) => listFollowUpsDue(ctx, today));
    await time("Recovery", "promises", (ctx) => listPromises(ctx, today));
    await time("Recovery", "one customer", (ctx) => getCustomerRecovery(ctx, customer, today));
    await time("Recovery", "customer statement, the month", (ctx) => getCustomerStatement(ctx, customer, month));
    await time("Recovery", "customer statement, the year", (ctx) => getCustomerStatement(ctx, customer, year));
    // The balance summary, part by part, as the page asks for each.
    const balance = (asked: Record<string, string>) => readBalanceFilter({ on: today, to: today, ...asked }, today);
    await time("Recovery", "balance summary, who owes", (ctx) => getBalanceSummary(ctx, balance({})));
    await time("Recovery", "balance summary, the month day by day", (ctx) => getBalanceSummary(ctx, balance({ view: "change", from: month.from })));
    await time("Recovery", "balance summary, the year month by month", (ctx) => getBalanceSummary(ctx, balance({ view: "change", by: "month", from: year.from })));
    await time("Recovery", "balance summary, the month, no salesperson", (ctx) => getBalanceSummary(ctx, balance({ view: "change", from: month.from, person: NONE })));
    await time("Recovery", "balance summary, what is due", (ctx) => getBalanceSummary(ctx, balance({ view: "due" })));
    await time("Recovery", "balance summary, the overdue invoices as a file", (ctx) => getBalanceSummary(ctx, balance({ view: "due", open: LATE }), { whole: true }));

    // ── Cash and bank ─────────────────────────────────────────────────────────────────────────
    await time("Cash and bank", "daily expenses, the month", (ctx) => listDailyExpenses(ctx, month.from, month.to));
    await time("Cash and bank", "daily expenses, the year", (ctx) => listDailyExpenses(ctx, year.from, year.to));
    await time("Cash and bank", "money in", (ctx) => listMoneyInOut(ctx, "in"));
    await time("Cash and bank", "money out", (ctx) => listMoneyInOut(ctx, "out"));
    await time("Cash and bank", "transfers", (ctx) => listCashTransfers(ctx));
    await time("Cash and bank", "expenses", (ctx) => listCashExpenses(ctx));
    await time("Cash and bank", "tax to pay over", (ctx) => listOtherTaxUnpaid(ctx));

    // ── Stock ─────────────────────────────────────────────────────────────────────────────────
    await time("Stock", "on hand", (ctx) => listStockOnHand(ctx));
    await time("Stock", "transfers", (ctx) => listStockTransfers(ctx));
    await time("Stock", "branch transfers", (ctx) => listBranchTransfers(ctx));
    await time("Stock", "adjustments", (ctx) => listStockAdjustments(ctx));
    await time("Stock", "counts", (ctx) => listStockCounts(ctx));
    await time("Stock", "item choices", (ctx) => listItemChoices(ctx));
    await time("Stock reports", "choices", (ctx) => listStockReportChoices(ctx));
    for (const report of ["valuation", "movement", "ageing", "low-stock", "item-profit"] as const) {
      await time("Stock reports", `${report}, the month`, (ctx) => getStockReport(ctx, report, stock(month), today));
      await time("Stock reports", `${report}, the year`, (ctx) => getStockReport(ctx, report, stock(year), today));
    }
    await time("Stock reports", "movement of one item, the year", (ctx) => getStockReport(ctx, "movement", stock(year, item), today));

    // ── The books ─────────────────────────────────────────────────────────────────────────────
    for (const [label, period] of [["the month", month], ["the year", year]] as const) {
      await time("Reports", `trial balance, ${label}`, (ctx) => getTrialBalance(ctx, ledger(period)));
      await time("Reports", `profit and loss, ${label}`, (ctx) => getProfitAndLoss(ctx, ledger(period)));
      await time("Reports", `balance sheet, ${label}`, (ctx) => getBalanceSheet(ctx, ledger(period)));
      await time("Reports", `cash flow, ${label}`, (ctx) => getCashFlow(ctx, ledger(period)));
      await time("Reports", `general ledger of trade receivables, ${label}`, (ctx) => getGeneralLedger(ctx, ledger(period, receivables)));
    }
    await time("Reports", "general ledger of trade receivables, the year, as a file", (ctx) => getGeneralLedger(ctx, ledger(year, receivables), LEDGER_FILE + 1));
    await time("Reports", "accounts to choose from", (ctx) => listLedgerAccounts(ctx));
    await time("Journals", "list", (ctx) => listManualJournals(ctx));

    // ── Buying ────────────────────────────────────────────────────────────────────────────────
    await time("Purchases", "orders", (ctx) => listOrders(ctx));
    await time("Purchases", "orders to receive", (ctx) => listOrdersToReceive(ctx));
    await time("Purchases", "goods received", (ctx) => listGoodsReceipts(ctx));
    await time("Purchases", "order choices", (ctx) => getOrderChoices(ctx));
    await time("Purchases", "bills", (ctx) => listBills(ctx));
    await time("Purchases", "payments", (ctx) => listPayments(ctx));
    await time("Purchases", "returns", (ctx) => listReturns(ctx));
    await time("Purchases", "refunds from suppliers", (ctx) => listSupplierRefunds(ctx));
    await time("Purchases", "shipments", (ctx) => listShipments(ctx));
    await time("Purchases", "withholding to pay", (ctx) => getWithholdingPosition(ctx));
    await time("Purchases", "goods received not billed", (ctx) => getGrni(ctx));
    await time("Buying reports", "choices", (ctx) => listPurchaseReportChoices(ctx));
    for (const report of ["aged-payables", "withholding-register", "section-165", "grni"] as const) {
      await time("Buying reports", `${report}, the month`, (ctx) => getPurchaseReport(ctx, report, buying(month)));
      await time("Buying reports", `${report}, the year`, (ctx) => getPurchaseReport(ctx, report, buying(year)));
    }
    await time("Buying reports", "supplier statement, the year", (ctx) => getPurchaseReport(ctx, "supplier-statement", buying(year, supplier)));

    // ── Commission, payroll, settings ─────────────────────────────────────────────────────────
    await time("Commission", "plans", (ctx) => listPlans(ctx));
    await time("Commission", "earned, everyone", (ctx) => getEarned(ctx));
    await time("Commission", "earned, one person", (ctx) => getEarned(ctx, seller));
    await time("Commission", "payments", (ctx) => listCommissionPayments(ctx));
    await time("Commission", "statements, the month", (ctx) => listStatements(ctx, month));
    await time("Commission", "statements, the year", (ctx) => listStatements(ctx, year));
    await time("Commission", "one statement, the year", (ctx) => getCommissionStatement(ctx, seller, year));
    await time("Payroll", "employees", (ctx) => listEmployees(ctx, { on: today }));
    await time("Payroll", "runs", (ctx) => listRuns(ctx));
    await time("Payroll", "loans", (ctx) => listLoans(ctx));
    await time("Settings", "activity", (ctx) => listActivity(ctx));
    await time("Settings", "sign-ins", (ctx) => listSignIns(ctx));

    const [sizes] = await sql<{ invoices: number; lines: number; journal_lines: number; moves: number; customers: number; items: number }[]>`
      select (select count(*) from public.sales_documents where tenant_id = ${tenant.id} and kind = 'invoice' and status = 'submitted')::int as invoices,
             (select count(*) from public.sales_lines where tenant_id = ${tenant.id})::int as lines,
             (select count(*) from public.journal_lines where tenant_id = ${tenant.id})::int as journal_lines,
             (select count(*) from public.stock_moves where tenant_id = ${tenant.id})::int as moves,
             (select count(*) from public.customers where tenant_id = ${tenant.id})::int as customers,
             (select count(*) from public.items where tenant_id = ${tenant.id})::int as items`;
    const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value.toFixed(0)} ms`);
    const cell = (took: Took | undefined) => (!took ? "" : "refused" in took ? "not theirs" : "failed" in took ? `FAILED: ${took.failed.replaceAll("|", "/")}` : ms(took.best));
    const slowest = (timing: Timing) => Math.max(0, ...Object.values(timing.by).map((took) => ("best" in took ? took.best : 0)));
    const slow = timings.filter((timing) => Object.values(timing.by).some((took) => "failed" in took) || slowest(timing) > timing.limit);
    const n = (value: number) => value.toLocaleString("en");
    const table = [
      `Company of ${n(sizes.invoices)} posted invoices, ${n(sizes.lines)} sales lines, ${n(sizes.journal_lines)} journal lines, ${n(sizes.moves)} stock moves, ${n(sizes.customers)} customers, ${n(sizes.items)} items. ${month.from} to ${month.to} is "the month"; ${year.from} to ${year.to} is "the year". Each is the best of three runs; the bar is ${ms(LIMIT_MS)}, and ${ms(HOME_LIMIT_MS)} for Home.`,
      "",
      `| Where | What | ${timed.map((member) => ({ owner: "Owner", accountant: "Accountant", branch: "One branch" })[member]).join(" | ")} | Rows | |`,
      `|---|---|${timed.map(() => "---:").join("|")}|---:|---|`,
      ...timings.map((timing) => {
        const rows = timing.by.owner && "rows" in timing.by.owner ? (timing.by.owner.rows ?? "") : "";
        return `| ${timing.area} | ${timing.name} | ${timed.map((member) => cell(timing.by[member])).join(" | ")} | ${rows} | ${slow.includes(timing) ? "SLOW" : ""} |`;
      }),
    ];
    if (process.env.PERF_REPORT) writeFileSync(process.env.PERF_REPORT, `${table.join("\n")}\n`);
    if (process.env.PERF_JSON) writeFileSync(process.env.PERF_JSON, JSON.stringify(timings, null, 1));
    const said = [...table, "", slow.length === 0 ? `All ${timings.length} under the bar.` : `${slow.length} of ${timings.length} over the bar or failed: ${slow.map((timing) => `${timing.area}, ${timing.name}`).join("; ")}`];
    if (process.env.PERF_ENFORCE === "1" && slow.length > 0) throw new Error(said.at(-1));
    return said;
  } finally {
    await sql.end();
    await closeDb();
  }
}
