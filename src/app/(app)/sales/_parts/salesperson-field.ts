import type { RawDocument } from "@/modules/sales/rules";

/** Sent when something is typed in the Salesperson box that names nobody, so that it is refused and not dropped. */
export const NOBODY_FOUND = "nobody-found";

/**
 * The salesperson of a sale, from the form: one person or nobody, never a percentage. A draft
 * saved when a sale could still be shared keeps its shares (`keepShares`) until someone is chosen.
 */
export function salespersonFrom(formData: FormData): Pick<RawDocument, "shares" | "keepShares"> {
  if (formData.get("keepShares") === "yes") return { keepShares: true };
  const id = formData.get("salespersonId");
  return { shares: typeof id === "string" && id !== "" ? [{ userId: id, percent: "100" }] : [] };
}
