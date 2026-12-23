import "server-only";
import { withTenant } from "@/db";
import { todayIso } from "@/lib/format";
import { listFilterQuery, productFilterQuery, readListFilter, readProductFilter, type ListFilter, type ProductFilter } from "@/modules/product-summary/rules";
import { selectYearStart } from "@/modules/reports/queries";
import type { TenantContext } from "@/modules/tenant/rules";

export type Dates = { yearStart: string; today: string };
/** What the address asks for: one product's summary, or the list of them all. `query` writes it back into an address. */
export type Asked = { dates: Dates; query: (extra?: Record<string, string>) => string } & ({ product: ProductFilter; list: null } | { product: null; list: ListFilter });

/** A branch the member does not work in is dropped: the database would show them nothing for it anyway. */
export async function loadProductAsked(session: TenantContext, raw: Record<string, unknown>): Promise<Asked> {
  const today = todayIso(new Date());
  const dates = { today, yearStart: await withTenant(session.userId, session.tenantId, (tx) => selectYearStart(tx, session.tenantId, today)) };
  const mine = <T extends { branchId: string | null }>(filter: T): T => (filter.branchId !== null && session.branchIds !== null && !session.branchIds.includes(filter.branchId) ? { ...filter, branchId: null } : filter);
  const asked = readProductFilter(raw, dates);
  if (asked) {
    const product = mine(asked);
    return { dates, product, list: null, query: (extra) => productFilterQuery(product, extra) };
  }
  const list = mine(readListFilter(raw));
  return { dates, product: null, list, query: (extra) => listFilterQuery(list, extra) };
}
