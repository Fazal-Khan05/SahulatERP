import Decimal from "decimal.js";
import { formatAmount } from "@/lib/money";
import { can, type MemberRole, type ModuleState } from "@/modules/tenant/rules";

// Pure rules for the "Approvals and alerts" card on Home: which lines a member may be shown, and the
// words of each. No I/O. Nothing here is stored; queries.ts counts what the books hold today.

export const ALERT_KEYS = ["reorder", "overdue", "cheques", "promises", "bills", "orders", "draft-invoices", "draft-bills", "draft-counts"] as const;
export type AlertKey = (typeof ALERT_KEYS)[number];

/** How many days a draft may sit before it is asked about; and how far ahead a supplier bill is called due soon. */
export const DRAFT_DAYS = 7;
export const BILL_DAYS = 7;
/** A promise that was broken stops being news after this many days. */
export const BROKEN_PROMISE_DAYS = 30;

/**
 * The lines this role is shown, in the order they appear: each only for the roles that can
 * already read that thing, and only while its module is on. A role that reads none of them
 * (the payroll administrator) is shown nothing.
 */
export function alertKeysFor(role: MemberRole, modules: ModuleState): AlertKey[] {
  const wants: Record<AlertKey, boolean> = {
    overdue: modules.collections && can(role, "recovery.read"),
    promises: modules.collections && can(role, "recovery.read"),
    cheques: modules.collections && can(role, "receipt.read"),
    orders: modules.sales && can(role, "sales.read"),
    bills: modules.purchasing && can(role, "supplier_bill.read"),
    reorder: modules.inventory && can(role, "stock.read"),
    "draft-invoices": modules.sales && can(role, "sales.read"),
    "draft-bills": modules.purchasing && can(role, "supplier_bill.read"),
    "draft-counts": modules.inventory && can(role, "stock_count.read"),
  };
  return ALERT_KEYS.filter((key) => wants[key]);
}

export type AlertLine = {
  key: AlertKey;
  /** The screen where the person deals with it. */
  href: string;
  /** "3 customers are past due". */
  title: string;
  /** The figures that matter, in a few words. */
  detail: string;
  count: number;
  /** Money owed or due, when the line has an amount. */
  amount: Decimal | null;
  /** Something late or broken, not only waiting. */
  urgent: boolean;
};

const many = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;

/** What each query counted. Lines with nothing to show are left out by `lineFor`. */
export type AlertCounts = {
  reorder: { count: number };
  overdue: { count: number; amount: Decimal };
  cheques: { count: number; amount: Decimal };
  promises: { dueToday: number; broken: number };
  bills: { overdue: number; soon: number; amount: Decimal };
  orders: { count: number };
  "draft-invoices": { count: number };
  "draft-bills": { count: number };
  "draft-counts": { count: number };
};

export function lineFor<K extends AlertKey>(key: K, found: AlertCounts[K]): AlertLine | null {
  const c = found as AlertCounts[AlertKey];
  switch (key) {
    case "reorder": {
      const { count } = c as AlertCounts["reorder"];
      return count === 0 ? null : { key, href: "/stock", title: many(count, "item is at or below its reorder level", "items are at or below their reorder level"), detail: "Stock to buy or move", count, amount: null, urgent: false };
    }
    case "overdue": {
      const { count, amount } = c as AlertCounts["overdue"];
      return count === 0 ? null : { key, href: "/recovery/overdue", title: many(count, "customer is past due", "customers are past due"), detail: `${formatAmount(amount)} overdue`, count, amount, urgent: true };
    }
    case "cheques": {
      const { count, amount } = c as AlertCounts["cheques"];
      return count === 0 ? null : { key, href: "/receipts/cheques", title: many(count, "customer cheque is due to deposit", "customer cheques are due to deposit"), detail: `${formatAmount(amount)} in all, dated today or earlier`, count, amount, urgent: false };
    }
    case "promises": {
      const { dueToday, broken } = c as AlertCounts["promises"];
      const count = dueToday + broken;
      if (count === 0) return null;
      const parts = [dueToday > 0 ? `${dueToday} due today` : null, broken > 0 ? `${broken} broken` : null].filter(Boolean);
      return { key, href: "/recovery/follow-ups", title: many(count, "promise to pay needs a call", "promises to pay need a call"), detail: parts.join(", "), count, amount: null, urgent: broken > 0 };
    }
    case "bills": {
      const { overdue, soon, amount } = c as AlertCounts["bills"];
      const count = overdue + soon;
      if (count === 0) return null;
      const parts = [overdue > 0 ? `${overdue} overdue` : null, soon > 0 ? `${soon} due within ${BILL_DAYS} days` : null].filter(Boolean);
      return { key, href: "/purchases/bills", title: many(count, "supplier bill is due or overdue", "supplier bills are due or overdue"), detail: `${parts.join(", ")}; ${formatAmount(amount)} to pay`, count, amount, urgent: overdue > 0 };
    }
    case "orders": {
      const { count } = c as AlertCounts["orders"];
      return count === 0 ? null : { key, href: "/sales?kind=order", title: many(count, "order is waiting for approval", "orders are waiting for approval"), detail: "Over the customer's credit limit", count, amount: null, urgent: false };
    }
    case "draft-invoices": {
      const { count } = c as AlertCounts["draft-invoices"];
      return count === 0 ? null : { key, href: "/sales?kind=invoice", title: many(count, "draft invoice is", "draft invoices are") + ` over ${DRAFT_DAYS} days old`, detail: "Post or cancel", count, amount: null, urgent: false };
    }
    case "draft-bills": {
      const { count } = c as AlertCounts["draft-bills"];
      return count === 0 ? null : { key, href: "/purchases/bills", title: many(count, "draft supplier bill is", "draft supplier bills are") + ` over ${DRAFT_DAYS} days old`, detail: "Post or delete", count, amount: null, urgent: false };
    }
    case "draft-counts": {
      const { count } = c as AlertCounts["draft-counts"];
      return count === 0 ? null : { key, href: "/stock/counts", title: many(count, "draft inventory count is", "draft inventory counts are") + ` over ${DRAFT_DAYS} days old`, detail: "Finish or delete", count, amount: null, urgent: false };
    }
  }
}
