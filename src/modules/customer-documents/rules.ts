import { readPeriod } from "@/modules/recovery/rules";

// Pure rules for the one PDF of an invoice, the customer's ledger and the signed delivery receipt.

export const PARTS = ["invoice", "ledger", "receipt"] as const;
export type Part = (typeof PARTS)[number];

export type FullPdfChoice = { parts: ReadonlySet<Part>; period: { from: string; to: string } };

/**
 * What was asked for, from the address: every part when none is named, and the ledger from the
 * first of this month to today when no dates are.
 */
export function readFullPdfChoice(params: URLSearchParams, today: string): FullPdfChoice {
  const named = params.getAll("part");
  const parts = PARTS.filter((part) => named.length === 0 || named.includes(part));
  return { parts: new Set(parts), period: readPeriod({ from: params.get("from"), to: params.get("to") }, today) };
}

/** The file's name, from the invoice's: SI-2627-00001-full.pdf. */
export const fullPdfName = (invoiceFile: string): string => invoiceFile.replace(/\.pdf$/, "-full.pdf");
