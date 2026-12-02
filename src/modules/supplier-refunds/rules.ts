import Decimal from "decimal.js";
import { cleanText } from "@/lib/text";
import { isIsoDate } from "@/modules/currencies/rules";
import { parseBillAmount } from "@/modules/supplier-bills/rules";

// Pure rules for money back from a supplier (Batch C). No I/O.
//
// A supplier pays back some of what it holds of the company's: what is left of a payment made
// ahead (an advance), or of what it owes back for goods sent back (a return's credit). The form
// lists each of those with what is left of it, and the amount taken back of each; their sum is
// the money that came in. Everything is decimal.js.

export const REFUND_STATUSES = ["posted", "cancelled"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
export const REFUND_STATUS_LABELS: Record<RefundStatus, string> = { posted: "Recorded", cancelled: "Cancelled" };

/** Money back can take from this many payments and returns at once. */
export const MAX_REFUND_SOURCES = 200;

/** Something the supplier holds of the company's: what is left of a payment or of a return's credit. */
export type RefundSource = { kind: "payment" | "return"; id: string; number: string; date: string; left: Decimal };

export type RawRefundLine = { kind?: unknown; id?: unknown; amount?: unknown };
export type RefundLine = { kind: "payment" | "return"; id: string; amount: Decimal };

export type RawRefund = { key?: unknown; date?: unknown; supplierId?: unknown; branchId?: unknown; accountId?: unknown; reference?: unknown; note?: unknown; lines?: readonly RawRefundLine[] };
export type RefundDraft = { key: string; date: string; supplierId: string; branchId: string; accountId: string; reference: string | null; note: string | null; lines: RefundLine[] };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const isNil = (typed: string) => /^0+(\.0+)?$/.test(typed);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cleans what was typed for money back, or gives the first thing that is wrong in plain words. */
export function readRefund(raw: RawRefund): { ok: true; refund: RefundDraft } | { ok: false; reason: string } {
  const key = text(raw.key);
  if (!UUID.test(key)) return { ok: false, reason: "Reload the page and enter the money back again." };
  if (!isIsoDate(raw.date)) return { ok: false, reason: "Enter the day the money came back." };
  const supplierId = text(raw.supplierId);
  if (supplierId === "") return { ok: false, reason: "Choose the supplier." };
  const branchId = text(raw.branchId);
  if (branchId === "") return { ok: false, reason: "Choose the branch." };
  const accountId = text(raw.accountId);
  if (accountId === "") return { ok: false, reason: "Choose the cash or bank account the money came into." };
  const reference = cleanText(raw.reference);
  if (reference.length > 60) return { ok: false, reason: "The cheque number or reference: use at most 60 characters." };
  const note = cleanText(raw.note);
  if (note.length > 500) return { ok: false, reason: "Note: use at most 500 characters." };
  const lines: RefundLine[] = [];
  for (const row of raw.lines ?? []) {
    const id = text(row.id);
    const typed = text(row.amount);
    if (id === "" || typed === "" || isNil(typed)) continue;
    const kind = row.kind === "payment" ? "payment" : row.kind === "return" ? "return" : null;
    if (!kind) return { ok: false, reason: "Reload the page and enter the money back again." };
    const parsed = parseBillAmount(typed);
    if (!parsed.ok) return { ok: false, reason: `Line ${lines.length + 1}: ${parsed.reason}` };
    if (lines.some((line) => line.kind === kind && line.id === id)) return { ok: false, reason: "A payment or a return is on the form twice." };
    lines.push({ kind, id, amount: parsed.amount });
  }
  if (lines.length === 0) return { ok: false, reason: "Enter how much came back of at least one payment made ahead or goods sent back." };
  if (lines.length > MAX_REFUND_SOURCES) return { ok: false, reason: `Money back can take from at most ${MAX_REFUND_SOURCES} payments and returns at once.` };
  return { ok: true, refund: { key: key.toLowerCase(), date: raw.date, supplierId, branchId, accountId, reference: reference === "" ? null : reference, note: note === "" ? null : note, lines } };
}

/**
 * What the lines take back: each no more than is left of its payment or return, which is dated on
 * or before the day. Returns the total and what of it came from advances and from returns.
 */
export function takeBack(on: string, lines: readonly RefundLine[], sources: readonly RefundSource[]): { ok: true; total: Decimal; advances: Decimal; credits: Decimal } | { ok: false; reason: string } {
  let advances = new Decimal(0);
  let credits = new Decimal(0);
  for (const line of lines) {
    const source = sources.find((row) => row.kind === line.kind && row.id === line.id);
    if (!source) return { ok: false, reason: "A payment or return on the form has nothing left to give back. Reload the page." };
    if (source.date > on) return { ok: false, reason: `${source.number} is dated ${source.date.split("-").reverse().join("-")}, after the day the money came back.` };
    if (line.amount.gt(source.left)) return { ok: false, reason: `${source.number}: ${source.left.toFixed(2)} is left of it, so ${line.amount.toFixed(2)} cannot come back of it.` };
    if (line.kind === "payment") advances = advances.plus(line.amount);
    else credits = credits.plus(line.amount);
  }
  return { ok: true, total: advances.plus(credits), advances, credits };
}
