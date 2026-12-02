import { readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { it } from "vitest";
import { closeDb, withTenant } from "@/db";
import { adminSql } from "../../tests/support/admin-db";
import { assertSafeDatabase, PERF_COMPANY } from "./seed";

// The speed check's plan reader (docs/later/speed-check.md): EXPLAIN ANALYZE of the statements in
// the file PERF_SQL (separated by a line "-- next"), as PERF_AS (owner, accountant or branch: the
// members perf:extras adds), through the identity proof, so that a plan is the one the app gets.
// :tenant, :from and :to (PERF_FROM, PERF_TO) are filled in; the plans are written to PERF_OUT.
// Statements in one file share a connection, which shows a plan kept from earlier calls.
//   PERF_ACTION=explain PERF_SQL=q.sql PERF_OUT=plans.txt npx vitest run --config vitest.perf.config.ts scripts/perf/explain.run.ts
it.skipIf(process.env.PERF_ACTION !== "explain")("explain", async () => {
  assertSafeDatabase();
  const admin = adminSql();
  const [tenant] = await admin<{ id: string; created_by: string }[]>`select id, created_by from public.tenants where name = ${PERF_COMPANY}`;
  const who = process.env.PERF_AS ?? "owner";
  const accountants = await admin<{ user_id: string; branch_ids: string[] | null }[]>`select user_id, branch_ids from public.memberships where tenant_id = ${tenant.id} and role = 'accountant' order by branch_ids nulls first`;
  const userId = who === "owner" ? tenant.created_by : who === "accountant" ? accountants[0].user_id : accountants.find((a) => a.branch_ids)!.user_id;
  await admin.end();
  const out: string[] = [];
  for (const text of readFileSync(process.env.PERF_SQL!, "utf8").split(/^-- next$/m)) {
    const q = text.replaceAll(":tenant", `'${tenant.id}'::uuid`).replaceAll(":from", `'${process.env.PERF_FROM ?? "2026-07-01"}'::date`).replaceAll(":to", `'${process.env.PERF_TO ?? "2026-12-02"}'::date`).trim();
    if (!q) continue;
    const rows = await withTenant(userId, tenant.id, (tx) => tx.execute<{ "QUERY PLAN": string }>(sql.raw(`explain (analyze, buffers off) ${q}`)));
    out.push(`== ${q.slice(0, 120).replaceAll("\n", " ")}`, ...[...rows].map((r) => r["QUERY PLAN"]), "");
  }
  writeFileSync(process.env.PERF_OUT!, out.join("\n"));
  await closeDb();
}, 3_600_000);
