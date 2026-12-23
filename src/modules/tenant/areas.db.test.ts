import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminSql, hasAdminDb, type AdminSql } from "../../../tests/support/admin-db";
import { ACTION_LABELS } from "./activity-labels";
import { AREAS, LEVELS, MEMBER_ROLES, areaLevel, rolesToGive } from "./rules";

// Is every table and every function the app may use covered by a person's own permissions
// (docs/later/permissions.md)? The database is asked for all there are, so one a later step adds
// fails here by name until it is given an area:
//
//   a table:     SELECT app.guard_table('new_table', '{sales}', '{sales}');
//   a function:  SELECT app.guard_function('new_function', '{sales}', 'edit');
//
// in its own migration, after its GRANTs. The same goes for a function written out again: the
// check is part of its text, and app.guard_function() puts it back.
//
// Skipped when the database URL is absent.

/** Open on purpose, each with the reason. What is opened here is still behind the table's own policies. */
const OPEN_TABLES: Record<string, string> = {
  "audit_log INSERT": "whoever does something writes its audit row, in any area",
  "branches SELECT": "every screen names branches",
  "company_setup SELECT": "every screen asks whether the company is registered for sales tax",
  "currencies SELECT": "every amount",
  "exchange_rates SELECT": "purchases and imports are priced with them",
  "fiscal_periods SELECT": "every document's date is checked against them",
  "invitations SELECT": "the table's own policies: an owner, or who made it",
  "jobs INSERT": "work queued by any screen",
  "modules_enabled SELECT": "the menu",
  "print_settings SELECT": "every print",
  "salary_tax_slabs SELECT": "the law's own table, no company figures",
  "settings SELECT": "the product's name and logo, on every page",
  "statutory_rates SELECT": "the law's own table, no company figures",
  "tax_categories SELECT": "sales and purchases are taxed with them",
  "tax_rates SELECT": "sales and purchases are taxed with them",
  "tenants SELECT": "the company's name",
  "warehouses SELECT": "sales, purchases and stock name them",
  "withholding_rules SELECT": "payments and expenses withhold with them",
};

/** Functions that ask nothing about areas, each with the reason. */
const OPEN_FUNCTIONS: Record<string, string> = {
  enter: "says who is signed in",
  current_user_id: "who is signed in",
  tenant_id: "who is signed in",
  tenant_role: "who is signed in",
  tenant_branch_ids: "who is signed in",
  member_tenant_ids: "who is signed in",
  payroll_is_member: "yes or no about one member",
  my_sales_people: "a person's own ids",
  commission_team: "ids only: a person and those under them",
  audit_action_reserved: "asks about a word",
  create_tenant: "a new company, where there is no membership yet",
  change_member: "an owner only, and an owner has no limits",
  set_member_active: "an owner only, and an owner has no limits",
  set_member_access: "an owner only, and an owner has no limits",
  invite_member: "an owner, or a person with the tick; it gives nothing they do not have",
  may: "the question itself",
  unlimited: "the question itself",
  may_upload: "the question itself, for files",
  file_in_reach: "the question itself, for one file",
  file_is_loose: "yes or no: is this file attached to nothing yet",
  audit_in_reach: "the question itself, for one kind of row in the activity log",
  ledger_in_reach: "the question itself, for the ledger's accounts",
  receipt_file_visible: "asked by a policy of files, beside the area policy",
  receipt_file_out_of_reach: "asked by a policy of files; it only takes away",
  delivery_file_visible: "asked by a policy of files, beside the area policy",
  delivery_file_out_of_reach: "asked by a policy of files; it only takes away",
  storage_may: "the question itself, for the file store",
  storage_role: "asked by policies of the file store, beside its area policies",
  storage_receipt_reader: "asked by a policy of the file store, beside its area policy",
  storage_receipt_writer: "asked by a policy of the file store, beside its area policy",
  storage_receipt_out_of_reach: "asked by a policy of the file store; it only takes away",
  storage_delivery_reader: "asked by a policy of the file store, beside its area policy",
  storage_delivery_writer: "asked by a policy of the file store, beside its area policy",
  storage_delivery_out_of_reach: "asked by a policy of the file store; it only takes away",
};

/** Reads the memberships itself, is called by no one directly, and asks nothing: each with the reason. */
const INNER_MEMBERSHIP_READERS: Record<string, string> = {
  commission_after_document: "a trigger: works out commission when a document is posted, whoever posts it",
  member_to_change: "inside change_member and the like, which only an owner gets through",
  other_active_owner: "yes or no: is there another owner",
  sales_person_offered: "yes or no about one person of the sales team",
  sync_employee_sales_person: "a trigger: keeps the sales team in step with the employees",
};

/** The check as app.guard_function() writes it: the first thing the function does. */
const GATE = /\nBEGIN\n {2}PERFORM app\.needs\('\{([a-z_,]+)\}'::text\[\], '(view|edit)'\);\n/;
/** The two that are one statement and ask inside it. */
const ASKS_INSIDE: Record<string, RegExp> = {
  branch_transfer_places: /AND app\.may\('\{inventory\}', 'view'\)/,
  commission_statement_people: /OR app\.may\('\{commissions\}', 'view'\) IS NOT TRUE THEN ARRAY\[\]/,
};
const ASKED = /app\.may\('\{([a-z_,]+)\}'::text\[\], '(view|edit)'::text\)/g;

type Policy = { table: string; name: string; permissive: boolean; cmd: string; qual: string; checked: string };

const hasDb = hasAdminDb();
let admin: AdminSql;
let policies: Policy[];
let functions: { name: string; text: string }[];

describe.skipIf(!hasDb)("a person's own permissions reach every table and every function", () => {
  beforeAll(async () => {
    admin = adminSql();
    policies = await admin<Policy[]>`
      select tablename as table, policyname as name, permissive = 'PERMISSIVE' as permissive, cmd, coalesce(qual, '') as qual, coalesce(with_check, '') as checked
      from pg_policies where schemaname = 'public'`;
    functions = await admin<{ name: string; text: string }[]>`
      select p.proname as name, p.prosrc as text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app' and exists (
        select 1 from pg_roles r where r.rolname in ('app_runtime', 'anon', 'authenticated')
          and has_function_privilege(r.rolname, p.oid, 'execute') and has_schema_privilege(r.rolname, n.oid, 'usage'))
      order by 1`;
  });
  afterAll(() => admin.end());

  it("agrees with the app on what each role has in each area, and whom each role may invite", async () => {
    const rows = await admin<{ role: (typeof MEMBER_ROLES)[number]; area: (typeof AREAS)[number]; level: number }[]>`
      select r::text as role, a as area, app.role_area(r, a) as level from unnest(enum_range(null::public.member_role)) r, unnest(${[...AREAS]}::text[]) a`;
    expect(rows).toHaveLength(MEMBER_ROLES.length * AREAS.length);
    for (const { role, area, level } of rows) expect(`${role} ${area} ${LEVELS[level]}`).toBe(`${role} ${area} ${areaLevel(role, area)}`);
    const gives = await admin<{ role: (typeof MEMBER_ROLES)[number]; roles: string[] }[]>`
      select r::text as role, app.roles_to_give(r)::text[] as roles from unnest(enum_range(null::public.member_role)) r`;
    for (const { role, roles } of gives) expect([...roles].sort(), role).toEqual([...rolesToGive(role)].sort());
  });

  it("has a restrictive policy on every table for everything the app may do to it", async () => {
    const rights = await admin<{ table: string; cmd: string }[]>`
      select c.relname as table, x.cmd from pg_class c, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) x(cmd)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and case when x.cmd = 'DELETE' then has_table_privilege('app_runtime', c.oid, x.cmd) else has_any_column_privilege('app_runtime', c.oid, x.cmd) end
      order by 1, 2`;
    expect(rights.length).toBeGreaterThan(250);
    const missing: string[] = [];
    const open: string[] = [];
    for (const { table, cmd } of rights) {
      const policy = policies.find((p) => p.table === table && p.cmd === cmd && p.name === `area_${cmd.toLowerCase()}` && !p.permissive);
      const asked = policy ? (cmd === "INSERT" ? [policy.checked] : cmd === "UPDATE" ? [policy.qual, policy.checked] : [policy.qual]) : [];
      if (asked.length > 0 && asked.every((text) => text === "true")) open.push(`${table} ${cmd}`);
      else if (asked.length === 0 || !asked.every((text) => /app\.may(_upload)?\(/.test(text))) missing.push(`${table} ${cmd}`);
    }
    expect(missing, "these have no area: use app.guard_table() in the migration that adds them").toEqual([]);
    expect(open.sort(), "open to every member: say why in OPEN_TABLES, or give them an area").toEqual(Object.keys(OPEN_TABLES).sort());
  });

  it("gives the app no other way in: no table for the Data API, and no function outside the schema app", async () => {
    const tables = await admin`
      select c.relname, r.rolname from pg_class c, pg_roles r where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f') and r.rolname in ('anon', 'authenticated')
        and (has_any_column_privilege(r.rolname, c.oid, 'SELECT') or has_any_column_privilege(r.rolname, c.oid, 'INSERT') or has_any_column_privilege(r.rolname, c.oid, 'UPDATE') or has_table_privilege(r.rolname, c.oid, 'DELETE'))`;
    expect([...tables]).toEqual([]);
    // Supabase keeps an event trigger's function here (rls_auto_enable). Nobody can call one of those.
    const outside = await admin`
      select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.prorettype <> 'event_trigger'::regtype
        and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`;
    expect([...outside]).toEqual([]);
  });

  it("knows the area of every kind of row in the activity log", async () => {
    // From the names on the Activity screen, the app's code, and the database's own functions.
    const files = readdirSync("src/modules", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("commands.ts") || f.endsWith("posting.ts"));
    const written = files.flatMap((f) => [...readFileSync(join("src/modules", f), "utf8").matchAll(/action:[^,\n]*?["`]([a-z_]+\.[a-z_]+)["`](?:\s*:\s*"([a-z_]+\.[a-z_]+)")?/g)].flatMap((m) => [m[1], m[2]]));
    const reserved = functions.length > 0 ? await admin<{ action: string }[]>`
      select distinct m[1] as action from pg_proc p, regexp_matches(p.prosrc, $re$'([a-z_]+[.][a-z_]+)'$re$, 'g') m
      where p.pronamespace = 'app'::regnamespace and (p.proname like 'audit_reserved%' or p.prosrc like '%INSERT INTO public.audit_log%')` : [];
    const drafts = ["quotation", "order", "delivery", "invoice", "credit_note"].map((kind) => `sales_${kind}.create`);
    const actions = [...new Set([...Object.keys(ACTION_LABELS), ...written, ...reserved.map((r) => r.action), ...drafts])].filter((a): a is string => a !== undefined && a !== "statement.csv");
    expect(actions.length).toBeGreaterThan(150);
    const unknown = await admin<{ action: string }[]>`select a as action from unnest(${actions}::text[]) a where app.audit_areas(a) is null order by 1`;
    expect(unknown.map((r) => r.action), "give these an area in app.audit_areas(), written out again in the migration that adds them").toEqual([]);
  });

  it("asks at the start of every function the app and the file store may call", () => {
    expect(functions.length).toBeGreaterThan(120);
    const uncovered = functions.filter(({ name, text }) => !(name in OPEN_FUNCTIONS) && !(ASKS_INSIDE[name] ?? GATE).test(text)).map((f) => f.name);
    expect(uncovered, "these ask nothing: use app.guard_function() in the migration that adds or rewrites them").toEqual([]);
    // A reason kept for a function that is gone, or that now asks, is a reason nobody reads.
    const stale = Object.keys(OPEN_FUNCTIONS).filter((name) => !functions.some((f) => f.name === name && !GATE.test(f.text)));
    expect(stale).toEqual([]);
  });

  it("holds back every way into the file store, which has no session of the app and reads roles by the sign-in", async () => {
    const store = await admin<Policy[]>`
      select tablename as table, policyname as name, permissive = 'PERMISSIVE' as permissive, cmd, coalesce(qual, '') as qual, coalesce(with_check, '') as checked
      from pg_policies where schemaname = 'storage'`;
    const ways = [...new Set(store.filter((p) => p.permissive).map((p) => `${p.table} ${p.cmd}`))].sort();
    expect(ways).toEqual(["objects INSERT", "objects SELECT"]);
    for (const way of ways) {
      const need = way.endsWith("SELECT") ? "view" : "edit";
      const held = store.filter((p) => !p.permissive && `${p.table} ${p.cmd}` === way && (p.qual + p.checked).includes(`app.storage_may(objects.name, '${need}'::text)`));
      expect(held.length, `${way} needs a restrictive policy that asks app.storage_may()`).toBe(1);
    }
  });

  it("knows every function that reads the memberships itself, where a role can be read past app.tenant_role()", async () => {
    const readers = await admin<{ name: string; text: string }[]>`
      select p.proname as name, p.prosrc as text from pg_proc p
      where p.pronamespace = 'app'::regnamespace and p.prokind = 'f' and pg_get_functiondef(p.oid) ~ 'public[.]memberships' order by 1`;
    expect(readers.length).toBeGreaterThan(15);
    const unknown = readers.filter(({ name, text }) => !GATE.test(text) && !(name in OPEN_FUNCTIONS) && !(name in INNER_MEMBERSHIP_READERS)).map((f) => f.name);
    expect(unknown, "these may decide by the role alone: ask app.may() or app.storage_may() too, or give the reason").toEqual([]);
    expect(Object.keys(INNER_MEMBERSHIP_READERS).filter((name) => !readers.some((f) => f.name === name))).toEqual([]);
  });

  it("takes nothing away from a role by its own mapping: whoever a policy or a function names has one of its areas", async () => {
    // Someone with one unrelated area lowered is asked about every other area by what their role
    // has there. If a role named by a table's own policy had none of the table's areas, that
    // person would lose a table nobody took away.
    const asks = new Map<string, { role: string; areas: string; need: string; where: string }>();
    const note = (roles: Iterable<string>, areas: string, need: string, where: string) => {
      for (const role of roles) asks.set(`${where} ${role}`, { role, areas: `{${areas}}`, need, where });
    };
    const named = (text: string, pattern: RegExp) => new Set([...text.matchAll(pattern)].map((m) => m[1]));
    for (const area of policies.filter((p) => p.name.startsWith("area_"))) {
      const asked = [...(area.qual + area.checked).matchAll(ASKED)];
      // The two that ask more than one thing (a customer's or a supplier's contact) are asked below, in access.test.ts.
      if (asked.length === 0 || new Set(asked.map((m) => m[1])).size > 1) continue;
      for (const own of policies.filter((p) => p.permissive && p.table === area.table && p.cmd === area.cmd)) {
        note(named(own.qual + own.checked, /'([a-z_]+)'::member_role/g), asked[0][1], asked[0][2], `${area.table} ${area.cmd}`);
      }
    }
    for (const { name, text } of functions) {
      const gate = GATE.exec(text);
      if (gate) note(named(text, /'(owner|accountant|sales_manager|salesperson|recovery_officer|warehouse_manager|payroll_administrator|auditor)'/g), gate[1], gate[2], `app.${name}`);
    }
    expect(asks.size).toBeGreaterThan(700);
    const rows = [...asks.values()];
    const answers = await admin<{ role: string; where: string }[]>`
      select x.role, x."where" from jsonb_to_recordset(${admin.json(rows)}) as x (role public.member_role, areas text[], need text, "where" text)
      where not app.access_allows(x.role, '{}'::jsonb, x.areas, x.need)`;
    // app.reverse_journal names the auditor only to choose the words of its refusal.
    expect(answers.map((a) => `${a.where}: ${a.role}`).sort()).toEqual(["app.reverse_journal: auditor"]);
  });
});
