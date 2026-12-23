import "server-only";
import Decimal from "decimal.js";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { isWalkInCustomer } from "@/modules/counter-sales/queries";
import { getPrintSettings } from "@/modules/letterhead/queries";
import { contacts, customers } from "@/modules/parties/schema";
import { seesWholeBalance } from "@/modules/recovery/rules";
import { getSalesDocument, selectBaseCurrency, type SalesDocument } from "@/modules/sales/queries";
import { salesDocuments } from "@/modules/sales/schema";
import { selectSalesTeam } from "@/modules/sales-team/queries";
import { namer, worksElsewhere } from "@/modules/sales-team/rules";
import { can, type TenantContext } from "@/modules/tenant/rules";
import { amountInWords, printTitle, printable, showsPrices } from "./rules";

/** The buyer as the document kept them when it was submitted, with their code and phones as they are now. */
export type PrintedBuyer = { name: string; code: string | null; phones: string[]; ntn: string | null; cnic: string | null; strn: string | null; address: string | null; province: string | null };

/** Everything a printed sales document and its PDF show. */
export type PrintableDocument = {
  document: SalesDocument & { number: string };
  title: string;
  /** False on a delivery note, and for a reader outside the sales team. */
  prices: boolean;
  buyer: PrintedBuyer;
  /** The total in words, on documents that show prices in rupees. */
  words: string | null;
  /** Who sold it, for the sales team's own documents; null for a reader outside it. */
  salesperson: string | null;
  /** On an invoice: what the customer owed in the books just before it. Null where it is not to be shown. */
  previousBalance: Decimal | null;
};

/**
 * What the customer owed just before an invoice was posted: everything in the books dated
 * earlier, and what was posted before it on the same day. Read from the receivables ledger as
 * the customer's statement is (app.customer_statement), so the two always agree.
 *
 * Null, so that nothing is printed, for anything but a posted invoice; for a walk-in buyer; when
 * the invoice is not in the currency the books are kept in; when the company switched it off;
 * and for a reader whose role does not see what customers owe, or who works in some branches
 * only and would see a part of it as if it were the whole.
 */
export async function selectPreviousBalance(tx: Tx, ctx: TenantContext, document: Pick<SalesDocument, "id" | "kind" | "status" | "number" | "date" | "customerId" | "currency">): Promise<Decimal | null> {
  if (document.kind !== "invoice" || document.status !== "submitted" || document.number === null) return null;
  if (!seesWholeBalance(ctx)) return null;
  const [walkIn, base] = await Promise.all([isWalkInCustomer(tx, ctx.tenantId, document.customerId), selectBaseCurrency(tx, ctx.tenantId)]);
  if (walkIn || base !== document.currency) return null;
  // The statement's first row is the balance brought forward, written before everything. An invoice's
  // journal is written in the moment the invoice is submitted; the invoice's own time is used, as
  // one that comes to nothing has no row in the statement.
  const [row] = await tx.execute<{ previous: string | null }>(sql`
    select sum(s.debit - s.credit)::text as previous
    from app.customer_statement(${document.customerId}::uuid, ${document.date}::date, ${document.date}::date) as s
    where s.written_at < (select d.submitted_at from public.sales_documents d where d.tenant_id = ${ctx.tenantId}::uuid and d.id = ${document.id}::uuid)`);
  return row?.previous == null ? null : new Decimal(row.previous);
}

/**
 * One sales document, ready to print, or null when it is not this company's, not one this member
 * may see, or still has no number.
 */
export async function getPrintableDocument(ctx: TenantContext, id: string): Promise<PrintableDocument | null> {
  const document = await getSalesDocument(ctx, id);
  if (!document || document.number === null || !printable(document.status)) return null;
  const prices = showsPrices(document.kind) && can(ctx.role, "sales.read");
  const { showPreviousBalance } = await getPrintSettings(ctx);
  const sellers = document.shares.length > 0 ? document.shares.map((share) => share.userId) : document.salespersonId ? [document.salespersonId] : [];
  const { snapshot, customer, phones, team, previousBalance } = await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [[snapshot], [customer], phones, team, previousBalance] = await Promise.all([
      tx
        .select({ ntn: salesDocuments.buyerNtn, cnic: salesDocuments.buyerCnic, strn: salesDocuments.buyerStrn, address: salesDocuments.buyerAddress, province: salesDocuments.buyerProvince })
        .from(salesDocuments)
        .where(and(eq(salesDocuments.tenantId, ctx.tenantId), eq(salesDocuments.id, document.id))),
      // The warehouse reads no customers: these two are then empty.
      tx.select({ code: customers.code }).from(customers).where(and(eq(customers.tenantId, ctx.tenantId), eq(customers.id, document.customerId))),
      tx
        .select({ phone: contacts.phone })
        .from(contacts)
        .where(and(eq(contacts.tenantId, ctx.tenantId), eq(contacts.customerId, document.customerId), isNotNull(contacts.phone)))
        .orderBy(desc(contacts.isPrimary), asc(contacts.createdAt))
        .limit(3),
      can(ctx.role, "sales.read") && sellers.length > 0
        ? selectSalesTeam(tx)
        : Promise.resolve([]),
      prices && showPreviousBalance ? selectPreviousBalance(tx, ctx, document) : Promise.resolve(null),
    ]);
    return { snapshot, customer, phones, team, previousBalance };
  });
  // By code and name, with or without a login. A sale credited to nobody is filed under whoever wrote it: an accountant is not its salesperson for that.
  const nameOf = namer(team);
  const named = sellers.filter((id) => team.some((person) => person.id === id && (document.shares.length > 0 || !worksElsewhere(person))));
  return {
    document: { ...document, number: document.number },
    title: printTitle(document.kind, document.taxed),
    prices,
    buyer: {
      name: document.customerName,
      code: customer?.code ?? null,
      phones: [...new Set(phones.map((row) => row.phone).filter((phone) => phone !== null))],
      ntn: snapshot?.ntn ?? null,
      cnic: snapshot?.cnic ?? null,
      strn: snapshot?.strn ?? null,
      address: snapshot?.address ?? null,
      province: snapshot?.province ?? null,
    },
    words: prices ? amountInWords(document.totals.total, document.currency) : null,
    salesperson: named.map(nameOf).join(", ") || null,
    previousBalance,
  };
}
