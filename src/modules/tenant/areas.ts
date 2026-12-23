import type { MemberRole, Permission } from "./rules";

// What one person may see and do, area by area (docs/later/permissions.md). A person's role is the
// starting point; the owner can lower an area for one person, and never raise it. No I/O.
//
// The database holds the same rules (drizzle/0060_member_permissions.sql): app.role_area() is the
// table of areaLevel() below for each role, and areas.db.test.ts compares the two.

export const AREAS = ["sales", "customers", "items", "receipts", "purchases", "inventory", "cash_bank", "payroll", "commissions", "accounts", "settings"] as const;
export type Area = (typeof AREAS)[number];

export const AREA_INFO: Record<Area, { label: string; about: string }> = {
  sales: { label: "Sales", about: "Quotations, orders, deliveries, invoices, returns and sales reports." },
  customers: { label: "Customers", about: "The customer list, addresses, contacts and credit limits." },
  items: { label: "Items and price lists", about: "The item list, units, categories and selling prices." },
  receipts: { label: "Money received", about: "Receipts, cheques, follow-ups, statements, refunds and bad debts." },
  purchases: { label: "Purchases and suppliers", about: "Suppliers, orders, goods received, bills, payments, imports and tax withheld." },
  inventory: { label: "Inventory", about: "Stock in each warehouse, transfers, counts, and what stock cost." },
  cash_bank: { label: "Cash, bank and expenses", about: "Cash and bank balances, daily expenses, transfers and reconciliation." },
  payroll: { label: "Payroll", about: "Employees, salaries, payslips and staff loans." },
  commissions: { label: "Commissions", about: "Commission plans, what each person earned, and the sales team." },
  accounts: { label: "Accounts and reports", about: "Journals, chart of accounts, financial reports, tax, fixed assets and period close. The journals include salaries and staff loans." },
  settings: { label: "Settings", about: "Company settings, members, files and the activity log." },
};

export const LEVELS = ["none", "view", "edit"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_LABELS: Record<Level, string> = { none: "No access", view: "View only", edit: "View and edit" };
const rank = (level: Level): number => LEVELS.indexOf(level);

/** One line of the Permissions form: the levels to choose from, the most first, and the one chosen now. */
export type AreaChoice = { area: Area; label: string; about: string; levels: Level[]; level: Level };

/** What the owner lowered for one person. An area that is not named is as the role has it. */
export type AreaLimits = Partial<Record<Area, Level>>;

/** What can() needs to know about someone. A session and a TenantContext are both one. */
export type Access = { role: MemberRole; limits?: AreaLimits | null; mayInvite?: boolean };

type PermissionGroup = Permission extends infer P ? (P extends `${infer G}.${string}` ? G : never) : never;

// Each permission belongs to the area its first word names here; a new word does not compile
// until it is given one. Two areas mean both are needed.
const GROUP_AREAS: Record<PermissionGroup, readonly Area[]> = {
  sales: ["sales"],
  sales_report: ["sales"],
  delivery: ["sales"],
  credit_note: ["sales"],
  // It sells and takes the money in one act.
  counter_sale: ["sales", "receipts"],
  customer: ["customers"],
  item: ["items"],
  price: ["items"],
  receipt: ["receipts"],
  recovery: ["receipts"],
  customer_refund: ["receipts"],
  bad_debt: ["receipts"],
  supplier: ["purchases"],
  purchase_order: ["purchases"],
  goods_receipt: ["purchases"],
  supplier_bill: ["purchases"],
  supplier_payment: ["purchases"],
  supplier_return: ["purchases"],
  market_purchase: ["purchases"],
  shipment: ["purchases"],
  stock: ["inventory"],
  stock_transfer: ["inventory"],
  stock_adjustment: ["inventory"],
  stock_count: ["inventory"],
  cash_bank: ["cash_bank"],
  payroll: ["payroll"],
  payroll_run: ["payroll"],
  staff_loan: ["payroll"],
  statutory_rate: ["payroll"],
  commission: ["commissions"],
  commission_earned: ["commissions"],
  sales_team: ["commissions"],
  currency: ["accounts"],
  tax: ["accounts"],
  tax_return: ["accounts"],
  period: ["accounts"],
  period_close: ["accounts"],
  year_close: ["accounts"],
  account: ["accounts"],
  journal: ["accounts"],
  opening: ["accounts"],
  report: ["accounts"],
  fixed_asset: ["accounts"],
  settings: ["settings"],
  branding: ["settings"],
  module: ["settings"],
  branch: ["settings"],
  warehouse: ["settings"],
  setup: ["settings"],
  member: ["settings"],
  audit: ["settings"],
  file: ["settings"],
};

/** The areas a permission needs, and how much of each: reading needs View only, anything else needs View and edit. */
export function permissionAreas(permission: Permission): { areas: readonly Area[]; need: Level } {
  return { areas: GROUP_AREAS[permission.split(".")[0] as PermissionGroup], need: /\.(read|own)$/.test(permission) ? "view" : "edit" };
}

/** Whether a person's own choices leave this permission alone. Their role is asked apart. */
export function limitsAllow(limits: AreaLimits | null | undefined, permission: Permission): boolean {
  if (!limits) return true;
  const { areas, need } = permissionAreas(permission);
  return areas.every((area) => rank(limits[area] ?? "edit") >= rank(need));
}

export const lower = (a: Level, b: Level): Level => (rank(a) <= rank(b) ? a : b);

// An area another cannot work without: a sale names a customer and items, so its screens would be
// full of blanks. Asked only of areas the role has at all.
export const AREA_NEEDS: Partial<Record<Area, readonly Area[]>> = {
  sales: ["customers", "items"],
  receipts: ["customers", "sales"],
  purchases: ["items"],
  inventory: ["items"],
  commissions: ["sales"],
};
