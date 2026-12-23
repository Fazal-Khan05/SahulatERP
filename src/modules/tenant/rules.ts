import { z } from "zod";
import * as money from "@/tracks/money";
import * as selling from "@/tracks/selling";
import * as stock from "@/tracks/stock";
import { AREAS, AREA_INFO, AREA_NEEDS, LEVELS, LEVEL_LABELS, limitsAllow, lower, permissionAreas, type Access, type Area, type AreaChoice, type AreaLimits, type Level } from "./areas";

export { AREAS, AREA_INFO, LEVELS, LEVEL_LABELS, type Access, type Area, type AreaLimits, type Level } from "./areas";

// Pure rules for tenants, memberships and branch scope. No I/O.

export const MEMBER_ROLES = [
  "owner",
  "accountant",
  "sales_manager",
  "salesperson",
  "recovery_officer",
  "warehouse_manager",
  "payroll_administrator",
  "auditor",
] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: "Owner",
  accountant: "Accountant",
  sales_manager: "Sales Manager",
  salesperson: "Salesperson",
  recovery_officer: "Recovery Officer",
  warehouse_manager: "Warehouse Manager",
  payroll_administrator: "Payroll Administrator",
  auditor: "Auditor",
};

// Who may do what. The database policies enforce the same split; this table decides what the
// screens offer and gives a clear refusal before a query is attempted.
//
// The steps built so far are listed here. A step built in one of the three tracks adds its
// permissions to its own file in src/tracks, never to this list (docs/PARALLEL.md).
export const CORE_PERMISSIONS = {
  "settings.read": ["owner", "auditor"],
  "branding.update": ["owner"],
  "module.update": ["owner"],
  "branch.create": ["owner"],
  "member.read": ["owner", "auditor"],
  "member.invite": ["owner"],
  // Changing a member's role or branches, and deactivating or reactivating them.
  "member.manage": ["owner"],
  "audit.read": ["owner", "auditor"],
  "file.read": ["owner", "auditor"],
  "file.upload": ["owner"],
  "currency.read": ["owner", "accountant", "auditor"],
  "currency.manage": ["owner", "accountant"],
  "currency.set_base": ["owner"],
  "tax.read": ["owner", "accountant", "auditor"],
  "tax.manage": ["owner", "accountant"],
  "customer.read": ["owner", "accountant", "auditor", "sales_manager", "salesperson", "recovery_officer"],
  "customer.manage": ["owner", "accountant", "sales_manager"],
  "supplier.read": ["owner", "accountant", "auditor", "warehouse_manager"],
  "supplier.manage": ["owner", "accountant"],
  "item.read": ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager"],
  "item.manage": ["owner", "accountant"],
  "price.read": ["owner", "accountant", "auditor", "sales_manager", "salesperson"],
  "price.manage": ["owner", "accountant", "sales_manager"],
  "warehouse.create": ["owner"],
  "setup.complete": ["owner"],
  "period.read": ["owner", "accountant", "auditor"],
  "period.manage": ["owner"],
  "account.read": ["owner", "accountant", "auditor"],
  "account.manage": ["owner", "accountant"],
  "account.seed": ["owner"],
  "journal.read": ["owner", "accountant", "auditor"],
  "journal.manage": ["owner", "accountant"],
  "opening.read": ["owner", "accountant", "auditor"],
  "opening.manage": ["owner", "accountant"],
  "report.read": ["owner", "accountant", "auditor"],
  "sales.read": ["owner", "accountant", "auditor", "sales_manager", "salesperson"],
  "sales.manage": ["owner", "accountant", "sales_manager", "salesperson"],
  "sales.approve_credit": ["owner"],
  "delivery.read": ["owner", "accountant", "auditor", "sales_manager", "salesperson", "warehouse_manager"],
  "delivery.manage": ["owner", "accountant", "sales_manager", "salesperson", "warehouse_manager"],
  "stock.cost.read": ["owner", "accountant", "auditor"],
} as const satisfies Record<string, readonly MemberRole[]>;

const PERMISSIONS = { ...CORE_PERMISSIONS, ...selling.permissions, ...stock.permissions, ...money.permissions } as const satisfies Record<string, readonly MemberRole[]>;

export type Permission = keyof typeof PERMISSIONS;

const holds = (role: MemberRole, permission: Permission): boolean => (PERMISSIONS[permission] as readonly MemberRole[]).includes(role);

/**
 * Whether this person may do something: their role says so, and the owner has not taken it away
 * from them (./areas.ts). It is given the person, never their role alone, so that nobody's own
 * choices are left out by accident.
 */
export function can(who: Access, permission: Permission): boolean {
  // The one thing the owner can add to a role, as a tick of its own: inviting people, within limits.
  if (permission === "member.invite" && mayBeInviter(who.role) && who.mayInvite === true) return true;
  return holds(who.role, permission) && (who.role === "owner" || limitsAllow(who.limits, permission));
}

/** Who can be given the tick: anyone but an owner, who invites already, and an auditor, who changes nothing. */
export const mayBeInviter = (role: MemberRole): boolean => role !== "owner" && role !== "auditor";

const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** The most a role gives in an area: "none" when it holds no permission there. */
export function areaLevel(role: MemberRole, area: Area): Level {
  const needs = ALL_PERMISSIONS.filter((p) => holds(role, p) && permissionAreas(p).areas.includes(area)).map((p) => permissionAreas(p).need);
  return needs.includes("edit") ? "edit" : needs.includes("view") ? "view" : "none";
}

/** What a person has in an area: what their role gives, or less if the owner lowered it. */
export function levelOf(who: Access, area: Area): Level {
  const base = areaLevel(who.role, area);
  return who.role === "owner" ? base : lower(base, who.limits?.[area] ?? "edit");
}

/** Whether everything `given` may do, `giver` may do too. Reading everyone's commission covers reading one's own. */
export function roleCovers(giver: MemberRole, given: MemberRole): boolean {
  return ALL_PERMISSIONS.every((p) => !holds(given, p) || holds(giver, p) || (p === "commission_earned.own" && holds(giver, "commission_earned.read")));
}

/** The roles someone may invite a person as: an owner any, anyone else only those their own role covers. */
export const rolesToGive = (role: MemberRole): MemberRole[] => (role === "owner" ? [...MEMBER_ROLES] : MEMBER_ROLES.filter((given) => mayBeInviter(given) && roleCovers(role, given)));

/**
 * The choices made for a person of a role, from a form or a request: `choices` names an area and
 * a level. `giver`, when it is not an owner, caps every area at what they have themselves. The
 * answer keeps only what is lower than the role gives; null when nothing is.
 */
export function readLimits(role: MemberRole, choices: Partial<Record<string, unknown>>, giver?: Access): { ok: true; limits: AreaLimits | null } | { ok: false; reason: string } {
  const limits: AreaLimits = {};
  if (role === "owner") return { ok: true, limits: null };
  for (const area of AREAS) {
    const base = areaLevel(role, area);
    if (base === "none") continue;
    const chosen = choices[area] ?? base;
    if (typeof chosen !== "string" || !(LEVELS as readonly string[]).includes(chosen)) return { ok: false, reason: `Choose what this person may do in ${AREA_INFO[area].label}.` };
    if (lower(chosen as Level, base) !== chosen) return { ok: false, reason: `${ROLE_LABELS[role]} has at most "${base === "view" ? "View only" : "View and edit"}" in ${AREA_INFO[area].label}. Give a wider role instead.` };
    const level = giver ? lower(chosen as Level, levelOf(giver, area)) : (chosen as Level);
    if (level !== base) limits[area] = level;
  }
  const has = (area: Area) => levelOf({ role, limits }, area) !== "none";
  for (const area of AREAS) {
    const missing = (AREA_NEEDS[area] ?? []).find((needed) => has(area) && areaLevel(role, needed) !== "none" && !has(needed));
    if (missing) return { ok: false, reason: `${AREA_INFO[area].label} needs ${AREA_INFO[missing].label}. Set ${AREA_INFO[missing].label} to at least View only, or ${AREA_INFO[area].label} to No access.` };
  }
  return { ok: true, limits: Object.keys(limits).length > 0 ? limits : null };
}

/**
 * The areas a form offers for a role, each with the levels to choose from and the one chosen now:
 * nothing above what the role gives, and nothing above what `giver` has when they are not an owner.
 */
export function areaChoices(role: MemberRole, limits: AreaLimits | null, giver?: Access): AreaChoice[] {
  if (role === "owner") return [];
  return AREAS.flatMap((area) => {
    const base = areaLevel(role, area);
    const top = giver ? lower(base, levelOf(giver, area)) : base;
    if (base === "none") return [];
    const levels = LEVELS.slice(0, LEVELS.indexOf(top) + 1).reverse();
    return [{ area, ...AREA_INFO[area], levels, level: lower(top, limits?.[area] ?? "edit") }];
  });
}

/** What was lowered for a person, in words: "Payroll: no access". Areas their role has nothing in are left out. */
export function limitsInWords(role: MemberRole, limits: AreaLimits | null): string[] {
  return AREAS.filter((area) => levelOf({ role, limits }, area) !== areaLevel(role, area)).map((area) => `${AREA_INFO[area].label}: ${LEVEL_LABELS[levelOf({ role, limits }, area)].toLowerCase()}`);
}

/** `null` means every branch; a list means only those branches; an empty list means none. */
export type BranchScope = readonly string[] | null;

export function seesBranch(scope: BranchScope, branchId: string): boolean {
  return scope === null || scope.includes(branchId);
}

export type MembershipSummary = {
  tenantId: string;
  tenantName: string;
  role: MemberRole;
  branchIds: string[] | null;
  /** What the owner lowered for this person, area by area; null for everything their role has. */
  limits: AreaLimits | null;
  /** The owner's tick: may invite people, never with more access than their own. */
  mayInvite: boolean;
  active: boolean;
  createdAt: Date;
};

/** Who is asking and for which company. Built from the verified session, never from the request. */
export type TenantContext = {
  userId: string;
  email: string;
  tenantId: string;
  tenantName: string;
  role: MemberRole;
  branchIds: string[] | null;
  /** As on MembershipSummary. The database asks again whatever is said here; left out, it is the role alone. */
  limits?: AreaLimits | null;
  mayInvite?: boolean;
};

/**
 * The membership a request runs under: the preferred tenant if the user is still an active member
 * of it, otherwise their oldest active membership. A tenant id the user does not belong to is
 * ignored, never trusted.
 */
export function resolveActiveMembership<M extends Pick<MembershipSummary, "tenantId" | "active" | "createdAt">>(
  memberships: readonly M[],
  preferredTenantId: string | null | undefined,
): M | null {
  const active = memberships.filter((m) => m.active);
  if (active.length === 0) return null;
  const preferred = active.find((m) => m.tenantId === preferredTenantId);
  if (preferred) return preferred;
  return [...active].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Enter a valid email address.").max(254));

// The password policy (Step 47). Length is what makes a password hard to guess, so there are no
// rules about kinds of character; a password is refused when it is short, made of a few characters
// over and over, one of the passwords people use most, or the product's name. Supabase Auth's own
// minimum is lower; 72 bytes is the bcrypt limit. A password chosen before the policy still works.
export const PASSWORD_MIN = 12;

const COMMON_PASSWORDS = new Set([
  "123456789012", "1234567890123", "12345678901234", "1234567890qwerty", "qwertyuiop12", "qwertyuiop123",
  "qwertyuiopasdf", "1q2w3e4r5t6y", "1qaz2wsx3edc", "password1234", "password12345", "passwordpassword",
  "pakistan1234", "pakistan12345", "pakistanzindabad", "iloveyou1234", "welcome12345", "admin1234567",
  "administrator", "abcdefghijkl", "abc123456789", "aaaaaaaaaaaa", "letmein12345", "football1234",
  "karachi12345", "lahore123456", "islamabad123", "bismillah123", "bismillah1234", "allahuakbar1",
]);

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(72, "Use at most 72 characters.")
  .refine((value) => new Set(value.toLowerCase()).size >= 5, "Use more different characters.")
  .refine((value) => !COMMON_PASSWORDS.has(value.toLowerCase()), "That password is one of the most used. Choose another.")
  .refine((value) => !/sahulat/i.test(value), "Do not use the product's name in the password.");

/** A new password must also not contain the name part of the member's own email address. */
export function passwordUsesEmail(password: string, email: string): boolean {
  const name = email.split("@")[0]?.toLowerCase() ?? "";
  return name.length >= 4 && password.toLowerCase().includes(name);
}

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password."),
});

export const newPasswordSchema = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords do not match.", path: ["confirm"] });

export const companyNameSchema = z
  .string()
  .trim()
  .min(2, "Enter the company name.")
  .max(120, "Use at most 120 characters.");

export const branchNameSchema = z
  .string()
  .trim()
  .min(1, "Enter the branch name.")
  .max(80, "Use at most 80 characters.");

export const inviteSchema = z
  .object({
    email: emailSchema,
    role: z.enum(MEMBER_ROLES, "Choose a role."),
    // null = every branch.
    branchIds: z.array(z.uuid()).min(1, "Choose at least one branch, or all branches.").nullable(),
    // What they may do in each area; an area left out is as the role has it. readLimits() reads it.
    choices: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((v) => v.role !== "owner" || v.branchIds === null, {
    message: "An owner always has every branch.",
    path: ["branchIds"],
  });

/** What the owner chose for one person on the Permissions screen. */
export const memberAccessSchema = z.object({
  userId: z.uuid("Choose a member from the list."),
  // The role the screen showed; the choices were made for it.
  role: z.enum(MEMBER_ROLES, "Choose a member from the list."),
  choices: z.record(z.string(), z.unknown()),
  mayInvite: z.boolean(),
});

export type InviteInput = z.infer<typeof inviteSchema>;

/** A member's new role and branches, as the owner chose them on the Members screen. */
export const memberChangeSchema = z
  .object({
    userId: z.uuid("Choose a member from the list."),
    role: z.enum(MEMBER_ROLES, "Choose a role."),
    // null = every branch.
    branchIds: z.array(z.uuid()).min(1, "Choose at least one branch, or all branches.").nullable(),
  })
  .refine((v) => v.role !== "owner" || v.branchIds === null, {
    message: "An owner always has every branch.",
    path: ["branchIds"],
  });

export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

// ── Modules ─────────────────────────────────────────────────────────────────────────────────────
// A company switches whole areas of the product on or off. A module that is off is invisible:
// no menu entry, no column, no report section.

export const MODULES = [
  "sales",
  "collections",
  "purchasing",
  "imports",
  "inventory",
  "cash_bank",
  "commissions",
  "payroll",
  "fbr",
] as const;

export type ModuleKey = (typeof MODULES)[number];
export type ModuleState = Record<ModuleKey, boolean>;

type ModuleInfo = {
  label: string;
  about: string;
  /** Modules that must be on for this one to work. */
  requires: readonly ModuleKey[];
  /** The state of a company that has never touched the switch. */
  onByDefault: boolean;
};

export const MODULE_INFO: Record<ModuleKey, ModuleInfo> = {
  sales: {
    label: "Sales",
    about: "Quotations, orders, deliveries, invoices and returns.",
    requires: ["inventory"],
    onByDefault: true,
  },
  collections: {
    label: "Collections",
    about: "Receipts, cheques, follow-ups and customer statements.",
    requires: ["sales", "cash_bank"],
    onByDefault: true,
  },
  purchasing: {
    label: "Purchases",
    about: "Purchase orders, goods received, supplier bills and payments.",
    requires: ["inventory"],
    onByDefault: true,
  },
  imports: {
    label: "Imports",
    about: "Shipments, customs charges and landed cost.",
    requires: ["purchasing"],
    onByDefault: true,
  },
  inventory: {
    label: "Inventory",
    about: "Stock in each warehouse, transfers, counts and valuation.",
    requires: [],
    onByDefault: true,
  },
  cash_bank: {
    label: "Cash and bank",
    about: "Bank and cash accounts, expenses, transfers and reconciliation.",
    requires: [],
    onByDefault: true,
  },
  commissions: {
    label: "Commissions",
    about: "Commission plans, accruals, releases on collection and statements.",
    requires: ["sales", "collections"],
    onByDefault: true,
  },
  payroll: {
    label: "Payroll",
    about: "Employees, payroll runs, payslips and statutory deductions.",
    requires: [],
    onByDefault: false,
  },
  fbr: {
    label: "FBR digital invoicing",
    about: "Sends sales invoices to FBR and prints the FBR number and QR code.",
    requires: ["sales"],
    onByDefault: false,
  },
};

/** The state of every module: the company's own choice where it made one, the default otherwise. */
export function resolveModules(choices: Partial<Record<ModuleKey, boolean>>): ModuleState {
  return Object.fromEntries(MODULES.map((key) => [key, choices[key] ?? MODULE_INFO[key].onByDefault])) as ModuleState;
}

function listLabels(keys: readonly ModuleKey[]): string {
  const labels = keys.map((key) => MODULE_INFO[key].label);
  return labels.length <= 1 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/**
 * The dependency rules. A module cannot be turned on while something it needs is off, and cannot
 * be turned off while something that needs it is on. Nothing is switched for the owner behind
 * their back; the refusal says what to change first.
 */
export function checkModuleChange(
  state: ModuleState,
  key: ModuleKey,
  enabled: boolean,
): { ok: true } | { ok: false; reason: string } {
  if (enabled) {
    const missing = MODULE_INFO[key].requires.filter((needed) => !state[needed]);
    if (missing.length > 0) {
      return { ok: false, reason: `Turn on ${listLabels(missing)} first. ${MODULE_INFO[key].label} needs it.` };
    }
  } else {
    const dependants = MODULES.filter((other) => state[other] && MODULE_INFO[other].requires.includes(key));
    if (dependants.length > 0) {
      return { ok: false, reason: `Turn off ${listLabels(dependants)} first. It needs ${MODULE_INFO[key].label}.` };
    }
  }
  return { ok: true };
}

// ── Navigation ──────────────────────────────────────────────────────────────────────────────────
// Each role gets its own short menu, written in that role's words. An entry appears only while
// its module is on. `href` is null until the screen behind the entry is built.
//
// The entries still to be built belong to the three tracks. Each track says where its entries
// lead in its own file in src/tracks; the words and the order stay here and do not change.

export type NavEntry = { label: string; href: string | null };

type NavSpec = readonly [label: string, module: ModuleKey | null, href?: string | null];

const LINKS = { ...selling.links, ...stock.links, ...money.links };

function roleNav(role: MemberRole, on: ModuleState): readonly NavSpec[] {
  const purchases = on.imports ? "Purchases and imports" : "Purchases";
  switch (role) {
    case "owner":
      return [
        ["Sales", "sales", "/sales"],
        ["Customers", "sales", "/customers"],
        ["Price lists", "sales", "/price-lists"],
        ["Collections", "collections", LINKS.collections],
        [purchases, "purchasing", LINKS.purchases],
        ["Suppliers", "purchasing", "/suppliers"],
        ["Inventory", "inventory", LINKS.stock],
        ["Items", "inventory", "/items"],
        ["Daily expenses", "cash_bank", LINKS.dailyExpenses],
        ["Cash and bank", "cash_bank", LINKS.cashAndBank],
        ["Fixed assets", null, "/fixed-assets"],
        ["Commissions", "commissions", LINKS.commissions],
        ["Payroll", "payroll", LINKS.payroll],
        ["Journals", null, "/journals"],
        ["Reports", null, "/reports"],
        ["Settings", null, "/settings"],
      ];
    case "auditor":
      return [
        ["Sales", "sales", "/sales"],
        ["Customers", "sales", "/customers"],
        ["Price lists", "sales", "/price-lists"],
        ["Collections", "collections", LINKS.collections],
        [purchases, "purchasing", LINKS.purchases],
        ["Suppliers", "purchasing", "/suppliers"],
        ["Inventory", "inventory", LINKS.stock],
        ["Items", "inventory", "/items"],
        ["Daily expenses", "cash_bank", LINKS.dailyExpenses],
        ["Cash and bank", "cash_bank", LINKS.cashAndBank],
        ["Fixed assets", null, "/fixed-assets"],
        ["Commissions", "commissions", LINKS.commissions],
        ["Payroll", "payroll", LINKS.payroll],
        ["Journals", null, "/journals"],
        ["Reports", null, "/reports"],
        ["Settings", null, "/settings"],
      ];
    case "accountant":
      return [
        ["Sales invoices", "sales", "/sales"],
        ["Customers", "sales", "/customers"],
        ["Price lists", "sales", "/price-lists"],
        ["Bills and payments", "purchasing", LINKS.billsAndPayments],
        ["Suppliers", "purchasing", "/suppliers"],
        // The founder's decision of 2026-11-18: the accountant sees the stock the books value.
        ["Inventory", "inventory", LINKS.stock],
        ["Items", "inventory", "/items"],
        ["Daily expenses", "cash_bank", LINKS.dailyExpenses],
        ["Bank and cash", "cash_bank", LINKS.cashAndBank],
        ["Fixed assets", null, "/fixed-assets"],
        ["Chart of accounts", null, "/settings/accounts"],
        ["Journals", null, "/journals"],
        ["Opening balances", null, "/settings/opening-balances"],
        // Batch G (2026-12-03): the month-end checklist, the lock and the year-end close.
        ["Period close", null, "/period-close"],
        ["Payroll", "payroll", LINKS.payroll],
        ["Reports", null, "/reports"],
        ["Exchange rates", null, "/settings/currencies"],
        ["Tax rates", null, "/settings/tax"],
      ];
    case "sales_manager":
      return [
        ["Sales", "sales", "/sales"],
        ["Customers", "sales", "/customers"],
        ["Price lists", "sales", "/price-lists"],
        ["Collections", "collections", LINKS.collections],
        ["Inventory", "inventory", LINKS.stock],
        ["Items", "inventory", "/items"],
        ["Commissions", "commissions", LINKS.commissions],
        ["Reports", null, LINKS.salesReports],
      ];
    case "salesperson":
      return [
        ["My customers", "sales", "/customers"],
        ["Orders", "sales", "/sales"],
        ["My commission", "commissions", LINKS.myCommission],
      ];
    case "recovery_officer":
      return [
        ["Cheques", "collections", LINKS.cheques],
        ["Overdue customers", "collections", LINKS.overdueCustomers],
        ["Follow-ups", "collections", LINKS.followUps],
        ["Receipts", "collections", LINKS.receipts],
        ["Customer statements", "collections", LINKS.customerStatements],
      ];
    case "warehouse_manager":
      return [
        ["Receive goods", "purchasing", LINKS.receiveGoods],
        ["Deliveries", "sales", "/sales?kind=delivery"],
        ["Transfers", "inventory", LINKS.transfers],
        ["Inventory", "inventory", LINKS.stock],
        ["Items", "inventory", "/items"],
        ["Inventory count", "inventory", LINKS.stockCount],
      ];
    case "payroll_administrator":
      return [
        ["Employees", "payroll", LINKS.employees],
        ["Payroll runs", "payroll", LINKS.payrollRuns],
        ["Payslips", "payroll", LINKS.payslips],
      ];
  }
}

/** The area each menu entry belongs to; null for one that shows only what the person may see anyway. */
export const NAV_AREAS: Record<string, Area | null> = {
  Sales: "sales",
  "Sales invoices": "sales",
  Orders: "sales",
  Deliveries: "sales",
  Customers: "customers",
  "My customers": "customers",
  "Price lists": "items",
  Items: "items",
  Collections: "receipts",
  Cheques: "receipts",
  "Overdue customers": "receipts",
  "Follow-ups": "receipts",
  Receipts: "receipts",
  "Customer statements": "receipts",
  Purchases: "purchases",
  "Purchases and imports": "purchases",
  "Bills and payments": "purchases",
  Suppliers: "purchases",
  "Receive goods": "purchases",
  Inventory: "inventory",
  Transfers: "inventory",
  "Inventory count": "inventory",
  "Daily expenses": "cash_bank",
  "Cash and bank": "cash_bank",
  "Bank and cash": "cash_bank",
  Commissions: "commissions",
  "My commission": "commissions",
  Payroll: "payroll",
  Employees: "payroll",
  "Payroll runs": "payroll",
  Payslips: "payroll",
  "Fixed assets": "accounts",
  Journals: "accounts",
  "Chart of accounts": "accounts",
  "Opening balances": "accounts",
  "Period close": "accounts",
  "Exchange rates": "accounts",
  "Tax rates": "accounts",
  Reports: null,
  Settings: "settings",
};

export function navFor(who: Access, on: ModuleState): NavEntry[] {
  const open = (label: string) => {
    const area = NAV_AREAS[label];
    return !who.limits || area === null || (area !== undefined && levelOf(who, area) !== "none");
  };
  return [
    { label: "Home", href: "/" },
    { label: "Approvals", href: "/inbox" },
    ...roleNav(who.role, on)
      .filter(([label, module]) => (module === null || on[module]) && open(label))
      .map(([label, , href]) => ({ label, href: href ?? null })),
    ...(who.role !== "owner" && can(who, "member.invite") ? [{ label: "Invite people", href: "/settings/members" }] : []),
  ];
}

// ── Branding ────────────────────────────────────────────────────────────────────────────────────

/** Shown wherever a company has not chosen its own name for the product, and before sign-in. */
export const DEFAULT_PRODUCT_NAME = "SahulatERP";

export const productNameSchema = z
  .string()
  .trim()
  .min(1, "Enter the product name.")
  .max(60, "Use at most 60 characters.");

export const LOGO_MAX_BYTES = 256 * 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type LogoType = (typeof LOGO_TYPES)[number];

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

/**
 * Accepts a logo by what the file actually is, not by its name or the type the browser claims.
 * SVG is refused on purpose: it can carry script.
 */
export function checkLogo(bytes: Uint8Array): { ok: true; contentType: LogoType } | { ok: false; reason: string } {
  if (bytes.length === 0) return { ok: false, reason: "Choose an image file." };
  if (bytes.length > LOGO_MAX_BYTES) return { ok: false, reason: "The logo must be 256 KB or smaller." };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ok: true, contentType: "image/png" };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { ok: true, contentType: "image/jpeg" };
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { ok: true, contentType: "image/webp" };
  }
  return { ok: false, reason: "Use a PNG, JPEG or WebP image." };
}
