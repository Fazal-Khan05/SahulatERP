import type { MemberRole } from "@/modules/tenant/rules";

/** Someone a sale can be credited to, as app.sales_team() gives them. */
export type SalesPerson = {
  /** What sales, plans and commission name them by: the login's id for someone who signs in. */
  id: string;
  code: string;
  name: string;
  /** For a login given to someone who already sold without one: who they are. */
  sameAs: string | null;
  /** On the employee list, which then keeps their code and name. */
  onPayroll: boolean;
  hasLeft: boolean;
  /** False once the owner has stopped offering them for new sales. */
  active: boolean;
  /** Whether a new sale can be credited to them today. */
  offered: boolean;
  signsIn: boolean;
  role: MemberRole | null;
  /** Told to the owner alone. */
  email: string | null;
};

const SALES_ROLES: readonly (MemberRole | null)[] = ["owner", "sales_manager", "salesperson"];

/** How a salesperson reads everywhere: "E-012 Ali Raza". */
export const personLabel = (person: Pick<SalesPerson, "code" | "name">): string => `${person.code} ${person.name}`;

/** The people whose code or name has every word typed, in any order. */
export function findPeople<P extends { label: string }>(people: readonly P[], typed: string): P[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return people.filter((person) => words.every((word) => person.label.toLowerCase().includes(word))).slice(0, 50);
}

/** The person a stored id stands for: itself, or whoever that login was given to. */
export const canonicalId = (people: readonly Pick<SalesPerson, "id" | "sameAs">[], id: string): string => people.find((person) => person.id === id)?.sameAs ?? id;

/** Names people by code and name, whatever id a stored row has for them. */
export function namer(people: readonly SalesPerson[]): (id: string) => string {
  const byId = new Map(people.map((person) => [person.id, person]));
  return (id) => {
    const found = byId.get(id);
    const person = found?.sameAs ? (byId.get(found.sameAs) ?? found) : found;
    return person ? personLabel(person) : "Someone who has left";
  };
}

/**
 * The people on the sales team's own page: everyone who could be credited with a sale, now or
 * before. A member who signs in to do something else (the warehouse, the accounts) is not listed.
 */
export const onSalesTeam = (person: SalesPerson): boolean => person.sameAs === null && (person.onPayroll || person.role === null || SALES_ROLES.includes(person.role));

/**
 * Signs in to do something other than sell (the accounts, the warehouse). A sale with nobody credited
 * is filed under whoever wrote it: when that is one of these, the sale has no salesperson.
 */
export const worksElsewhere = (person: Pick<SalesPerson, "role">): boolean => person.role !== null && !SALES_ROLES.includes(person.role);

export type RawSalesPerson = { code?: unknown; name?: unknown };

const tidy = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** What was typed for a salesperson, or what is wrong with it. An empty code is left for the database to give. */
export function readSalesPerson(raw: RawSalesPerson): { ok: true; code: string | null; name: string } | { ok: false; reason: string } {
  const code = tidy(raw.code);
  const name = tidy(raw.name);
  if (name.length < 2) return { ok: false, reason: "Enter the salesperson's name." };
  if (name.length > 120) return { ok: false, reason: "The name: use at most 120 characters." };
  if (code !== "" && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$/.test(code)) return { ok: false, reason: "The code: letters and numbers, up to 20, such as S-012." };
  return { ok: true, code: code === "" ? null : code, name };
}
