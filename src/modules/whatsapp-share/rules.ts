import Decimal from "decimal.js";
import { formatAmount } from "@/lib/money";

// Pure rules for sharing by WhatsApp: the customer's phone in international form, the short
// message, and the wa.me link. No I/O. Nothing is sent from here: the link opens WhatsApp on the
// person's own phone or computer with the message typed in, and they press send. No document file
// and no public link goes with it; the message says the PDF follows.

/** Pakistan's country code, assumed when a number is written without one. */
export const DEFAULT_COUNTRY_CODE = "92";

/**
 * A phone number as WhatsApp's link wants it: digits only, country code first, no plus sign.
 * Null when it cannot be read as a phone number.
 *
 *   0300-1234567, 0300 1234567, (0300) 1234567   -> 923001234567  (a leading 0 is dropped)
 *   +92 300 1234567, 0092 300 1234567            -> 923001234567
 *   3001234567                                   -> 923001234567  (ten digits: Pakistan, mobile)
 *   923001234567                                 -> 923001234567  (already has its country code)
 *   042-35761234                                 -> 924235761234  (a landline)
 *   +44 20 7946 0958                             -> 442079460958  (another country, with its plus)
 *
 * A number of 11 to 15 digits with no plus and no leading 0 is taken as already international.
 */
export function normalizePhone(raw: string | null | undefined, defaultCountry: string = DEFAULT_COUNTRY_CODE): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "" || !/^[0-9+()\s.-]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  if (digits === "") return null;
  let international: string;
  if (text.startsWith("+")) international = digits;
  else if (digits.startsWith("00")) international = digits.slice(2);
  else if (digits.startsWith("0")) international = defaultCountry + digits.slice(1);
  else if (digits.length <= 10) international = defaultCountry + digits;
  else international = digits;
  // A Pakistani number has nine digits (a landline) or ten (a mobile) after 92; any other country's
  // has at most 15 digits in all (the international standard).
  if (international.startsWith(DEFAULT_COUNTRY_CODE)) {
    const national = international.length - DEFAULT_COUNTRY_CODE.length;
    return national >= 9 && national <= 10 ? international : null;
  }
  return international.length >= 8 && international.length <= 15 && international[0] !== "0" ? international : null;
}

/** The link that opens WhatsApp with `text` typed in: to this number, or with none to choose a contact there. */
export function whatsappLink(phone: string | null | undefined, text: string, defaultCountry: string = DEFAULT_COUNTRY_CODE): { href: string; hasNumber: boolean } {
  const number = normalizePhone(phone, defaultCountry);
  return { href: `https://wa.me/${number ?? ""}?text=${encodeURIComponent(text)}`, hasNumber: number !== null };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day written so that no reader can mistake day for month: "9 Sep 2026". */
export const formatIsoDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

const PDF_LINE = "The PDF follows.";

type Common = { company: string; customer: string };

/** A posted invoice: who it is from, its number, the amount and the day it falls due. */
export function invoiceMessage(m: Common & { number: string; currency: string; total: Decimal; dueDate: string | null }): string {
  const due = m.dueDate ? `, due ${formatIsoDate(m.dueDate)}` : "";
  return `Dear ${m.customer}, this is ${m.company}. Invoice ${m.number} for ${m.currency} ${formatAmount(m.total)}${due}. ${PDF_LINE} Thank you for your business.`;
}

/** A customer statement: the period, and what the customer owes at its end (nothing, or paid ahead, said plainly). */
export function statementMessage(m: Common & { from: string; to: string; closing: Decimal; currency: string }): string {
  const period = `${formatIsoDate(m.from)} to ${formatIsoDate(m.to)}`;
  const balance = m.closing.gt(0) ? `the balance is ${m.currency} ${formatAmount(m.closing)}` : m.closing.isZero() ? "nothing is owing" : `you are ${m.currency} ${formatAmount(m.closing.abs())} ahead`;
  return `Dear ${m.customer}, this is ${m.company}. Your statement of account for ${period}: ${balance}. ${PDF_LINE} Thank you.`;
}

/** A reminder of what is overdue: the amount, the oldest invoice and the day it fell due. */
export function reminderMessage(m: Common & { currency: string; overdue: Decimal; oldestNumber: string | null; oldestDueDate: string }): string {
  const which = m.oldestNumber ? `Invoice ${m.oldestNumber}, the oldest, was due ${formatIsoDate(m.oldestDueDate)}.` : `The oldest was due ${formatIsoDate(m.oldestDueDate)}.`;
  return `Dear ${m.customer}, this is ${m.company}. A gentle reminder that ${m.currency} ${formatAmount(m.overdue)} is past its due date. ${which} ${PDF_LINE} If you have already paid, please ignore this and accept our thanks.`;
}
