import Decimal from "decimal.js";
import { readRupees } from "@/modules/cash-bank/rules";
import { isIsoDate } from "@/modules/currencies/rules";

// Money paid back to a customer (batch D): what is typed, cleaned, or the first thing that is
// wrong in plain words. The database checks it all again (app.record_customer_refund in
// drizzle/0050_customer_refunds_write_offs.sql), and alone knows the customer's credit on the day.

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const tidy = (value: unknown) => text(value).replace(/\s+/g, " ");

export type RawRefund = { customerId?: unknown; date?: unknown; accountId?: unknown; amount?: unknown; reference?: unknown; memo?: unknown };
export type Refund = { customerId: string; date: string; accountId: string; amount: Decimal; reference: string | null; memo: string | null };

export function readRefund(raw: RawRefund, today: string): { ok: true; refund: Refund } | { ok: false; reason: string } {
  const customerId = text(raw.customerId);
  if (customerId === "") return { ok: false, reason: "Choose the customer the money is paid back to." };
  if (!isIsoDate(raw.date)) return { ok: false, reason: "Enter the date." };
  if (raw.date > today) return { ok: false, reason: "That date has not come yet." };
  const accountId = text(raw.accountId);
  if (accountId === "") return { ok: false, reason: "Choose the cash or bank account the money is paid out of." };
  const amount = readRupees(raw.amount);
  if (!amount.ok) return amount;
  const reference = tidy(raw.reference);
  if ([...reference].length > 60) return { ok: false, reason: "The reference: use at most 60 characters." };
  const memo = tidy(raw.memo);
  if ([...memo].length > 300) return { ok: false, reason: "The note: use at most 300 characters." };
  return { ok: true, refund: { customerId, date: raw.date, accountId, amount: amount.amount, reference: reference || null, memo: memo || null } };
}

/** Where a customer's credit came from, as the refund form lists it. */
export type CreditSource = { kind: "receipt" | "credit_note"; id: string; number: string; date: string; left: Decimal };

export const SOURCE_WORDS: Record<CreditSource["kind"], string> = { receipt: "Advance on receipt", credit_note: "Credit note" };

/** What may be paid back: the credit of every source together. */
export const creditTotal = (sources: readonly Pick<CreditSource, "left">[]) => sources.reduce((sum, s) => sum.plus(s.left), new Decimal(0));
