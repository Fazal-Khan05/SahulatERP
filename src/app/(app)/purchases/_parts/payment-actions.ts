"use server";

import { refresh } from "next/cache";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { applyAdvance, applyAdvanceToOpening, cancelPayment, clearCheque, discardPayment, postPayment, savePaymentDraft, stopCheque } from "@/modules/supplier-payments/commands";
import { cancelRefund, recordRefund } from "@/modules/supplier-refunds/commands";
import { recordTaxChallan } from "@/modules/tax-paid-over/commands";

// The company always comes from the verified session, never from the form. Ids arrive bound to
// the action and are checked again in the command.

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

/** One list of a form's repeated field, as text. */
const column = (formData: FormData, name: string) => formData.getAll(name).map((value) => (typeof value === "string" ? value : ""));
const allocations = (formData: FormData) => {
  const bills = column(formData, "billId");
  const amounts = column(formData, "billAmount");
  return bills.map((billId, index) => ({ billId, amount: amounts[index] }));
};
const openingAllocations = (formData: FormData) => {
  const ids = column(formData, "openingId");
  const amounts = column(formData, "openingAmount");
  return ids.map((openingId, index) => ({ openingId, amount: amounts[index] }));
};

/**
 * Saves the payment as a draft and, when asked, posts it. `id` is null for a new one. The draft
 * is saved first, in its own transaction, so nothing typed is lost if posting is refused. The
 * supplier and the branch are chosen before the form is shown, and arrive bound to the action.
 */
export async function savePaymentAction(id: string | null, supplierId: string, branchId: string, loadedAt: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  const raw = {
    date: formData.get("date"),
    supplierId,
    branchId,
    accountId: formData.get("accountId"),
    reference: formData.get("reference"),
    note: formData.get("note"),
    amount: formData.get("amount"),
    foreignCurrency: formData.get("foreignCurrency"),
    foreignAmount: formData.get("foreignAmount"),
    allocations: allocations(formData),
    openingAllocations: openingAllocations(formData),
    method: formData.get("method"),
    chequeNumber: formData.get("chequeNumber"),
    chequeDate: formData.get("chequeDate"),
  };
  let saved: { id: string; updatedAt: Date };
  try {
    saved = await savePaymentDraft(session, id, raw, loadedAt);
  } catch (error) {
    return refusal("save supplier payment", error);
  }
  if (formData.get("intent") !== "post") return { location: `/purchases/payments/${saved.id}${id === null ? "" : "?saved=1"}` };
  try {
    await postPayment(session, saved.id, saved.updatedAt);
  } catch (error) {
    const refused = refusal("post supplier payment", error);
    // A new payment now exists as a draft: open it, so a second try does not make a second one.
    if (id === null) return { location: `/purchases/payments/${saved.id}?refused=1` };
    refresh();
    return { error: `Saved as a draft, but not posted. ${refused.error}` };
  }
  return { location: `/purchases/payments/${saved.id}` };
}

export async function discardPaymentAction(id: string, loadedAt: string): Promise<FormState> {
  const session = await requireTenant();
  try {
    await discardPayment(session, id, loadedAt);
  } catch (error) {
    return refusal("discard supplier payment", error);
  }
  return { location: "/purchases/payments" };
}

/** Sets what is left of a posted payment against bills of its supplier. */
export async function applyAdvanceAction(id: string, loadedAt: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await applyAdvance(session, id, { date: formData.get("date"), allocations: allocations(formData) }, loadedAt);
  } catch (error) {
    return refusal("apply supplier advance", error);
  }
  return { location: `/purchases/payments/${id}` };
}

/** Sets what is left of a posted payment against the supplier's opening bills. */
export async function applyOpeningAction(id: string, loadedAt: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await applyAdvanceToOpening(session, id, { date: formData.get("date"), allocations: openingAllocations(formData) }, loadedAt);
  } catch (error) {
    return refusal("apply supplier advance to opening bills", error);
  }
  return { location: `/purchases/payments/${id}` };
}

/** The bank paid a cheque issued to a supplier. `back` is the page to return to. */
export async function clearChequeAction(id: string, back: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await clearCheque(session, id, { date: formData.get("date") });
  } catch (error) {
    return refusal("clear supplier cheque", error);
  }
  return { location: back.startsWith("/purchases/") ? back : `/purchases/payments/${id}` };
}

/** A cheque issued to a supplier was stopped: its payment is cancelled. */
export async function stopChequeAction(id: string, back: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await stopCheque(session, id, { date: formData.get("date"), reason: formData.get("reason") });
  } catch (error) {
    return refusal("stop supplier cheque", error);
  }
  return { location: back.startsWith("/purchases/") ? back : `/purchases/payments/${id}` };
}

/** Records money back from a supplier. The supplier and the branch arrive bound to the action; the key is the form's own, so a second send records it once. */
export async function recordRefundAction(supplierId: string, branchId: string, key: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  const kinds = column(formData, "sourceKind");
  const ids = column(formData, "sourceId");
  const amounts = column(formData, "sourceAmount");
  let done: { id: string };
  try {
    done = await recordRefund(session, {
      key, supplierId, branchId, date: formData.get("date"), accountId: formData.get("accountId"), reference: formData.get("reference"), note: formData.get("note"),
      lines: ids.map((id, index) => ({ kind: kinds[index], id, amount: amounts[index] })),
    });
  } catch (error) {
    return refusal("record money back from supplier", error);
  }
  return { location: `/purchases/refunds/${done.id}` };
}

/** Cancels money back recorded by mistake. */
export async function cancelRefundAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await cancelRefund(session, id, { date: formData.get("date"), reason: formData.get("reason") });
  } catch (error) {
    return refusal("cancel money back from supplier", error);
  }
  return { location: `/purchases/refunds/${id}` };
}

/** Takes back a payment entered by mistake, with a reason. */
export async function cancelPaymentAction(id: string, loadedAt: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await cancelPayment(session, id, { date: formData.get("date"), reason: formData.get("reason") }, loadedAt);
  } catch (error) {
    return refusal("cancel supplier payment", error);
  }
  return { location: `/purchases/payments/${id}` };
}

/** Records a challan for the amounts withheld that were ticked. */
export async function recordChallanAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await recordTaxChallan(session, {
      kind: formData.get("kind"), paidOn: formData.get("paidOn"), accountId: formData.get("accountId"), challanNo: formData.get("challanNo"), note: formData.get("note"),
      entryIds: column(formData, "entryId"), expenseEntryIds: column(formData, "expenseEntryId"), runIds: column(formData, "runId"),
    });
  } catch (error) {
    return refusal("record withholding challan", error);
  }
  return { location: "/purchases/withholding" };
}
