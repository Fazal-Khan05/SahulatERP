import Decimal from "decimal.js";
import { readRupees } from "@/modules/cash-bank/rules";
import { isIsoDate } from "@/modules/currencies/rules";

// Writing off a bad debt (batch D): what is typed, cleaned, or the first thing that is wrong in
// plain words. The database checks it all again against what is still owed on each invoice
// (app.record_bad_debt_write_off in drizzle/0050_customer_refunds_write_offs.sql).

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const tidy = (value: unknown) => text(value).replace(/\s+/g, " ");

export type WriteOffTarget = { kind: "invoice" | "opening"; id: string; number: string | null; outstanding: Decimal };
export type RawWriteOff = { customerId?: unknown; date?: unknown; reason?: unknown; amounts?: Record<string, unknown> };
export type WriteOffLine = { kind: "invoice" | "opening"; id: string; amount: Decimal };
export type WriteOff = { customerId: string; date: string; reason: string; lines: WriteOffLine[] };

/**
 * A write-off as typed: an amount against each unpaid invoice the customer has (blank for one not
 * written off), none above what is still owed on it, at least one above nothing.
 */
export function readWriteOff(raw: RawWriteOff, open: readonly WriteOffTarget[], today: string): { ok: true; writeOff: WriteOff } | { ok: false; reason: string } {
  const customerId = text(raw.customerId);
  if (customerId === "") return { ok: false, reason: "Choose the customer." };
  if (!isIsoDate(raw.date)) return { ok: false, reason: "Enter the date." };
  if (raw.date > today) return { ok: false, reason: "That date has not come yet." };
  const lines: WriteOffLine[] = [];
  for (const target of open) {
    const typed = text(raw.amounts?.[target.id]);
    if (typed === "") continue;
    const amount = readRupees(typed);
    const name = target.number ?? "the opening balance";
    if (!amount.ok) return { ok: false, reason: `${name}: ${amount.reason}` };
    if (amount.amount.gt(target.outstanding)) return { ok: false, reason: `${name}: at most ${target.outstanding.toFixed(2)} is still owed on it.` };
    lines.push({ kind: target.kind, id: target.id, amount: amount.amount });
  }
  if (lines.length === 0) return { ok: false, reason: "Enter what is written off of at least one invoice." };
  const reason = tidy(raw.reason);
  if ([...reason].length < 3 || [...reason].length > 300) return { ok: false, reason: "Say why the debt is written off, in 3 to 300 characters." };
  return { ok: true, writeOff: { customerId, date: raw.date, reason, lines } };
}

export const writeOffTotal = (lines: readonly Pick<WriteOffLine, "amount">[]) => lines.reduce((sum, l) => sum.plus(l.amount), new Decimal(0));
