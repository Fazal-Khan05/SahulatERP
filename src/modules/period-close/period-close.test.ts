import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { seedAccounts, setAccountArchived } from "@/modules/ledger/commands";
import { listAccounts } from "@/modules/ledger/queries";
import type { AccountNode } from "@/modules/ledger/rules";
import { saveDraft } from "@/modules/manual-journals/commands";
import { openFiscalYear, setPeriodLocked } from "@/modules/numbering/commands";
import { getBalanceSheet, getGeneralLedger, getOwnerFigures, getProfitAndLoss, getRetainedEarningsStatement, getTrialBalance } from "@/modules/reports/queries";
import type { ReportFilter, ReportTable } from "@/modules/reports/rules";
import type { TenantContext } from "@/modules/tenant/rules";
import { adminSql, deleteTenants, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { postBacked } from "../../../tests/support/journal";
import { closeYear, undoYearClose } from "./commands";
import { getChecklist, getPeriodsAndCloses } from "./queries";

// The month-end checklist and the year-end close against a real database, through the app's own
// path (app_runtime, withTenant, row-level security): the closing journal, its number and audit
// rows, what the reports show across a closed year, undoing a close, and what the database
// refuses: roles, a month still open, an earlier year not closed, a closed year's month unlocked,
// closing twice. Skipped when the database URLs are absent.

const hasDb = hasAdminDb() && Boolean(process.env.DATABASE_URL);
const PREFIX = "zz-period-close-test";
const tenantA = randomUUID();
const tenantB = randomUUID();
const roles = ["owner", "accountant", "auditor", "salesperson"] as const;
const userIds = Object.fromEntries(roles.map((role) => [role, randomUUID()])) as Record<(typeof roles)[number], string>;
const ownerB = randomUUID();
const city = randomUUID();
const scopedId = randomUUID();
const ctx = (userId: string, role: TenantContext["role"], tenantId = tenantA, branchIds: string[] | null = null): TenantContext => ({ userId, email: `${role}-${userId.slice(0, 4)}@close.test`, tenantId, tenantName: "x", role, branchIds });
const as = Object.fromEntries(roles.map((role) => [role, ctx(userIds[role], role)])) as Record<(typeof roles)[number], TenantContext>;
const asB = ctx(ownerB, "owner", tenantB);
const scoped = ctx(scopedId, "accountant", tenantA, [city]);
const d = (value: string) => new Decimal(value);
const FY24 = "2024-07-01";
const FY25 = "2025-07-01";

let admin: AdminSql;
let chart: AccountNode[];
const account = (code: string) => chart.find((a) => a.code === code)!.id;
const filter = (from: string, to: string): ReportFilter => ({ from, to, branchId: null, accountId: null });
const cells = (table: ReportTable, first: string) => table.rows.find((row) => row.cells[0] === first)?.cells.map((c) => (c === null ? "" : typeof c === "string" ? c : c.toFixed(2)));

async function codeOf(who: TenantContext, statement: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await withTenant(who.userId, who.tenantId, (tx) => tx.execute(statement));
    return undefined;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}
const post = (date: string, debit: string, credit: string, amount: string, branchId?: string) =>
  withTenant(userIds.accountant, tenantA, (tx) =>
    postBacked(tx, as.accountant, { date, branchId }, [
      { accountId: account(debit), debit: d(amount) },
      { accountId: account(credit), credit: d(amount) },
    ]),
  );
async function lockYear(yearStart: string, locked = true) {
  const periods = await admin<{ id: string }[]>`select id from public.fiscal_periods where tenant_id = ${tenantA} and year_start = ${yearStart} order by starts_on`;
  for (const p of periods) await setPeriodLocked(as.owner, p.id, locked);
}
const journalLines = async (number: string) =>
  (
    await admin<{ line: string }[]>`
      select a.code || ' ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text as line from public.journals j
      join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
      where j.tenant_id = ${tenantA} and j.document_number = ${number} order by l.line_no`
  ).map((r) => r.line);

describe.skipIf(!hasDb)("period close and the year-end close", () => {
  beforeAll(async () => {
    admin = adminSql();
    const stale = await admin<{ id: string }[]>`select id from public.tenants where name like ${PREFIX + "%"}`;
    await deleteTenants(admin, stale.map((r) => r.id));
    await admin`insert into public.tenants (id, name, created_by) values (${tenantA}, ${PREFIX + " A"}, ${userIds.owner}), (${tenantB}, ${PREFIX + " B"}, ${ownerB})`;
    await admin`insert into public.branches (id, tenant_id, name, created_by) values (${city}, ${tenantA}, 'City', ${userIds.owner})`;
    await admin`insert into public.memberships ${admin([
      ...roles.map((role) => ({ tenant_id: tenantA, user_id: userIds[role], email: as[role].email, role, branch_ids: null, created_by: userIds.owner })),
      { tenant_id: tenantA, user_id: scopedId, email: scoped.email, role: "accountant", branch_ids: [city], created_by: userIds.owner },
      { tenant_id: tenantB, user_id: ownerB, email: asB.email, role: "owner", branch_ids: null, created_by: ownerB },
    ])}`;
    await seedAccounts(as.owner, "trading");
    await seedAccounts(asB, "trading");
    // Three fiscal years: July 2024 to June 2025, then 2025-26 (both ended), then 2026-27.
    await openFiscalYear(as.owner, { month: "7", year: "2024" });
    await openFiscalYear(as.owner, {});
    await openFiscalYear(as.owner, {});
    await openFiscalYear(asB, { month: "7", year: "2025" });
    chart = await listAccounts(as.owner);

    // 2024-25: other income of 1,000.
    await post("2024-08-01", "1111", "4200", "1000");
    // 2025-26: capital, sales at the City branch, rent, and the cost of what was sold: a profit of 50,000.
    await post("2025-07-05", "1111", "3100", "500000");
    await post("2025-08-10", "1111", "4100", "200000", city);
    await post("2025-09-01", "5230", "1111", "30000");
    await post("2026-06-30", "5100", "1230", "120000");
    // 2026-27 so far: sales and rent, a profit of 70,000.
    await post("2026-07-15", "1111", "4100", "80000");
    await post("2026-08-01", "5230", "1111", "10000");
  }, 240_000);

  afterAll(async () => {
    await deleteTenants(admin, [tenantA, tenantB]);
    await admin.end();
    await closeDb();
  }, 120_000);

  it("reads a month's checklist from the books, for those who keep or check the books of the whole company", async () => {
    const before = await getChecklist(as.accountant, "2025-09-01");
    expect(before.map((line) => [line.key, line.waiting])).toEqual([
      ["drafts:sales", 0],
      ["drafts:receipts", 0],
      ["drafts:purchases", 0],
      ["drafts:stock", 0],
      ["drafts:journals", 0],
      ["stock_counts:stock", 0],
      ["payroll:payroll", 0],
      ["banks:banks", 0],
      ["goods_not_billed:purchases", 0],
      ["unbalanced:books", 0],
    ]);
    expect(before.every((line) => line.done)).toBe(true);
    // A journal left as a draft in the month is waiting, with a link to the journals.
    await saveDraft(as.accountant, null, { date: "2025-09-15", memo: "Half done", lines: [{ accountId: account("5230"), debit: "100" }, { accountId: account("1111"), credit: "100" }] });
    const after = await getChecklist(as.auditor, "2025-09-01");
    expect(after.find((line) => line.key === "drafts:journals")).toMatchObject({ waiting: 1, done: false, href: "/journals", label: "1 journal draft dated in the month" });
    expect((await getChecklist(as.owner, "2025-10-01")).find((line) => line.key === "drafts:journals")!.waiting).toBe(0);
    await expect(getChecklist(as.salesperson, "2025-09-01")).rejects.toThrow("Only an owner, an accountant or an auditor");
    await expect(getChecklist(scoped, "2025-09-01")).rejects.toThrow("works in every branch");
    expect(await codeOf(as.salesperson, sql`select * from app.period_close_checklist('2025-09-01'::date)`)).toBe("42501");
    expect(await codeOf(scoped, sql`select * from app.period_close_checklist('2025-09-01'::date)`)).toBe("42501");
    expect(await codeOf(as.owner, sql`select * from app.period_close_checklist('2025-09-15'::date)`)).toBe("SE423");
  });

  it("refuses to close a year with a month open, one not ended, or out of order, and refuses roles that do not close", async () => {
    await expect(closeYear(as.accountant, FY25)).rejects.toThrow("Lock every month of the year first");
    expect(await codeOf(as.accountant, sql`select app.close_fiscal_year(${FY25}::date)`)).toBe("SE403");
    await lockYear(FY25);
    // The earlier year still holds its income: years are closed in order.
    await expect(closeYear(as.accountant, FY25)).rejects.toThrow("Close the earlier year first");
    expect(await codeOf(as.accountant, sql`select app.close_fiscal_year(${FY25}::date)`)).toBe("SE406");
    // A year that has not ended, even with every month locked.
    await lockYear("2026-07-01");
    expect(await codeOf(as.owner, sql`select app.close_fiscal_year('2026-07-01'::date)`)).toBe("SE404");
    await lockYear("2026-07-01", false);
    // Not a year of this company, and roles that do not close.
    expect(await codeOf(as.owner, sql`select app.close_fiscal_year('2023-07-01'::date)`)).toBe("SE402");
    expect(await codeOf(asB, sql`select app.close_fiscal_year(${FY24}::date)`)).toBe("SE402");
    expect(await codeOf(as.auditor, sql`select app.close_fiscal_year(${FY24}::date)`)).toBe("42501");
    expect(await codeOf(as.salesperson, sql`select app.close_fiscal_year(${FY24}::date)`)).toBe("42501");
    expect(await codeOf(scoped, sql`select app.close_fiscal_year(${FY24}::date)`)).toBe("42501");
    await expect(closeYear(as.auditor, FY24)).rejects.toThrow("Only an owner or an accountant");
    // The app's role cannot write a close of its own.
    expect(await codeOf(as.owner, sql`insert into public.year_closes (tenant_id, year_start, year_end, number, profit, status, journal_id, created_by) values (${tenantA}, ${FY24}, '2025-06-30', 'YC-2425-00009', 0, 'posted', ${randomUUID()}, ${userIds.owner})`)).toBe("42501");
  });

  it("closes the years in order, each with one journal on its last day moving its income and expenses to retained earnings", async () => {
    await lockYear(FY24);
    const lastBefore = (await admin<{ locked_at: Date; locked_by: string }[]>`select locked_at, locked_by from public.fiscal_periods where tenant_id = ${tenantA} and year_start = ${FY24} and period_no = 12`)[0];
    expect(await closeYear(as.owner, FY24)).toBe("YC-2425-00001");
    expect(await journalLines("YC-2425-00001")).toEqual(["4200 1000 / 0", "3300 0 / 1000"]);
    // The last month is locked again exactly as it was.
    const lastAfter = (await admin<{ locked_at: Date; locked_by: string }[]>`select locked_at, locked_by from public.fiscal_periods where tenant_id = ${tenantA} and year_start = ${FY24} and period_no = 12`)[0];
    expect(lastAfter).toEqual(lastBefore);

    expect(await closeYear(as.accountant, FY25)).toBe("YC-2526-00001");
    expect(await journalLines("YC-2526-00001")).toEqual(["4100 200000 / 0", "5100 0 / 120000", "5230 0 / 30000", "3300 0 / 50000"]);
    const [journal] = await admin<{ journal_date: string; branch_id: string | null; source_type: string }[]>`
      select journal_date::text, branch_id, source_type from public.journals where tenant_id = ${tenantA} and document_number = 'YC-2526-00001'`;
    expect(journal).toEqual({ journal_date: "2026-06-30", branch_id: null, source_type: "year_close" });
    const audit = await admin<{ action: string; actor_role: string }[]>`
      select action, actor_role::text from public.audit_log where tenant_id = ${tenantA} and action in ('year_close.post') order by at`;
    expect(audit).toEqual([
      { action: "year_close.post", actor_role: "owner" },
      { action: "year_close.post", actor_role: "accountant" },
    ]);
    const { closes } = await getPeriodsAndCloses(as.auditor);
    expect(closes.map((c) => [c.number, c.status, c.profit])).toEqual([
      ["YC-2425-00001", "posted", "1000.0000"],
      ["YC-2526-00001", "posted", "50000.0000"],
    ]);

    // Never twice, and nothing behind it: a month of a closed year is not unlocked.
    await expect(closeYear(as.owner, FY25)).rejects.toThrow("already closed");
    const [march] = await admin<{ id: string }[]>`select id from public.fiscal_periods where tenant_id = ${tenantA} and starts_on = '2026-03-01'`;
    await expect(setPeriodLocked(as.owner, march.id, false)).rejects.toThrow("Undo the year's close");
    expect(await codeOf(as.owner, sql`update public.fiscal_periods set locked_at = null, locked_by = null where id = ${march.id}`)).toBe("SE401");
  });

  it("still shows a closed year's profit and loss, and its profit in retained earnings from the next day", async () => {
    const year = await getProfitAndLoss(as.auditor, filter(FY25, "2026-06-30"));
    expect(cells(year, "Net profit")).toEqual(["Net profit", "50000.00"]);
    const june = await getProfitAndLoss(as.owner, filter("2026-06-01", "2026-06-30"));
    expect(cells(june, "Net loss")).toEqual(["Net loss", "-120000.00"]);
    // The trial balance of the closed year shows its income and expenses as they were.
    const trial = await getTrialBalance(as.owner, filter(FY25, "2026-06-30"));
    expect(trial.rows.find((row) => row.cells[0] === "4100")?.cells.slice(4, 6).map((c) => (c === null ? "" : (c as Decimal).toFixed(0)))).toEqual(["", "200000"]);
    // A trial balance running past the year's end shows the balances after the close, as the ledger does.
    const across = await getTrialBalance(as.owner, filter("2026-01-01", "2026-08-31"));
    const closing = (code: string) => across.rows.find((row) => row.cells[0] === code)?.cells.slice(6, 8).map((c) => (c === null ? "" : (c as Decimal).toFixed(0)));
    expect(closing("4100")).toEqual(["", "80000"]);
    expect(closing("3300")).toEqual(["", "51000"]);
    // At the year's last day: the year's profit. The day after: in retained earnings, with nothing
    // left over from earlier years.
    const yearEnd = await getBalanceSheet(as.owner, filter(FY25, "2026-06-30"));
    expect(cells(yearEnd, "Profit for this fiscal year so far")).toEqual(["Profit for this fiscal year so far", "50000.00"]);
    expect(cells(yearEnd, "3300 Retained earnings")).toEqual(["3300 Retained earnings", "1000.00"]);
    expect(yearEnd.notes).toEqual([]);
    const next = await getBalanceSheet(as.owner, filter("2026-07-01", "2026-08-31"));
    expect(cells(next, "3300 Retained earnings")).toEqual(["3300 Retained earnings", "51000.00"]);
    expect(cells(next, "Profit for this fiscal year so far")).toEqual(["Profit for this fiscal year so far", "70000.00"]);
    expect(next.rows.some((row) => row.cells[0] === "Profit of earlier years, not yet moved to retained earnings")).toBe(false);
    expect(next.notes).toEqual([]);
    // The statement of retained earnings: the closing journal is not a direct posting.
    const statement = await getRetainedEarningsStatement(as.owner, { from: FY25, to: "2026-06-30" });
    expect([statement.opening, statement.netProfit, statement.direct, statement.closing].map((v) => v.toFixed(0))).toEqual(["1000", "50000", "0", "51000"]);
    const owner = await getOwnerFigures(as.owner, filter(FY25, "2026-06-30"));
    expect(owner.profit.toFixed(0)).toBe("50000");
    // The general ledger shows the closing entry as it is.
    const ledger = await getGeneralLedger(as.owner, { ...filter(FY25, "2026-06-30"), accountId: account("3300") });
    expect(ledger!.rows.some((row) => row.cells.includes("YC-2526-00001"))).toBe(true);
  });

  it("is undone only by an owner with a reason, the later year first, and can then be closed again", async () => {
    await expect(undoYearClose(as.accountant, FY25, "Wrong")).rejects.toThrow("Only an owner");
    expect(await codeOf(as.accountant, sql`select app.undo_fiscal_year_close(${FY25}::date, 'A mistake')`)).toBe("42501");
    await expect(undoYearClose(as.owner, FY25, "")).rejects.toThrow("Say why");
    expect(await codeOf(as.owner, sql`select app.undo_fiscal_year_close(${FY25}::date, '')`)).toBe("SE400");
    expect(await codeOf(as.owner, sql`select app.undo_fiscal_year_close(${FY24}::date, 'Out of order')`)).toBe("SE409");
    expect(await codeOf(as.owner, sql`select app.undo_fiscal_year_close('2026-07-01'::date, 'Not closed')`)).toBe("SE408");

    await undoYearClose(as.owner, FY25, "A June bill was missed");
    const [close] = await admin<{ status: string; reverse_reason: string; journal_date: string; lines: string }[]>`
      select c.status, c.reverse_reason, r.journal_date::text,
        (select string_agg(a.code || ' ' || trim_scale(l.debit)::text || ' / ' || trim_scale(l.credit)::text, ', ' order by l.line_no) from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = r.id) as lines
      from public.year_closes c join public.journals r on r.id = c.reversal_journal_id where c.tenant_id = ${tenantA} and c.number = 'YC-2526-00001'`;
    expect(close).toEqual({ status: "reversed", reverse_reason: "A June bill was missed", journal_date: "2026-06-30", lines: "4100 0 / 200000, 5100 120000 / 0, 5230 30000 / 0, 3300 50000 / 0" });
    expect((await admin`select 1 from public.audit_log where tenant_id = ${tenantA} and action = 'year_close.undo'`).length).toBe(1);
    // The reports read as before the close.
    expect(cells(await getProfitAndLoss(as.owner, filter(FY25, "2026-06-30")), "Net profit")).toEqual(["Net profit", "50000.00"]);
    const next = await getBalanceSheet(as.owner, filter("2026-07-01", "2026-08-31"));
    expect(cells(next, "Profit of earlier years, not yet moved to retained earnings")).toEqual(["Profit of earlier years, not yet moved to retained earnings", "50000.00"]);
    expect(cells(next, "3300 Retained earnings")).toEqual(["3300 Retained earnings", "1000.00"]);

    // Now a month can be unlocked, the missed bill posted, and the year closed again with a new number.
    const [june] = await admin<{ id: string }[]>`select id from public.fiscal_periods where tenant_id = ${tenantA} and starts_on = '2026-06-01'`;
    await setPeriodLocked(as.owner, june.id, false);
    await post("2026-06-20", "5270", "1111", "5000");
    await setPeriodLocked(as.owner, june.id, true);
    // An archived account with a balance for the year is named, to be restored first.
    await setAccountArchived(as.owner, account("5270"), true);
    await expect(closeYear(as.accountant, FY25)).rejects.toThrow("Account 5270 is archived");
    expect(await codeOf(as.accountant, sql`select app.close_fiscal_year(${FY25}::date)`)).toBe("SE432");
    await setAccountArchived(as.owner, account("5270"), false);
    expect(await closeYear(as.accountant, FY25)).toBe("YC-2526-00002");
    expect(await journalLines("YC-2526-00002")).toEqual(["4100 200000 / 0", "5100 0 / 120000", "5230 0 / 30000", "5270 0 / 5000", "3300 0 / 45000"]);
    const { closes } = await getPeriodsAndCloses(as.owner);
    expect(closes.filter((c) => c.yearStart === FY25).map((c) => [c.number, c.status])).toEqual([
      ["YC-2526-00001", "reversed"],
      ["YC-2526-00002", "posted"],
    ]);
    expect(cells(await getBalanceSheet(as.owner, filter("2026-07-01", "2026-08-31")), "3300 Retained earnings")).toEqual(["3300 Retained earnings", "46000.00"]);
  });
});
