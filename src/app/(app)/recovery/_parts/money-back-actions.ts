"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { recordWriteOff, undoWriteOff } from "@/modules/bad-debts/commands";
import { cancelCustomerRefund, recordCustomerRefund } from "@/modules/customer-refunds/commands";

// Batch D: money paid back to a customer, and a bad debt written off. The company always comes
// from the verified session, never from the form; ids are checked again by the database.

async function requireCollections() {
  const session = await requireTenant();
  if (!session.modules.collections) throw new UserError("Collections is switched off for this company.");
  return session;
}

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

export async function refundAction(customerId: string, _: FormState, formData: FormData): Promise<FormState> {
  let number: string;
  try {
    const session = await requireCollections();
    ({ number } = await recordCustomerRefund(session, {
      customerId,
      date: formData.get("date"),
      accountId: formData.get("accountId"),
      amount: formData.get("amount"),
      reference: formData.get("reference"),
      memo: formData.get("memo"),
      clientKey: formData.get("clientKey"),
    }));
  } catch (error) {
    return refusal("record customer refund", error);
  }
  refresh();
  return { ok: true, message: `Paid back as ${number}.` };
}

export async function cancelRefundAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  try {
    const session = await requireCollections();
    await cancelCustomerRefund(session, id, { date: formData.get("date"), reason: formData.get("reason") });
  } catch (error) {
    return refusal("cancel customer refund", error);
  }
  refresh();
  return { ok: true, message: "Cancelled." };
}

export async function writeOffAction(customerId: string, _: FormState, formData: FormData): Promise<FormState> {
  let id: string;
  try {
    const session = await requireCollections();
    const amounts: Record<string, unknown> = {};
    for (const [name, value] of formData.entries()) if (name.startsWith("amount:")) amounts[name.slice("amount:".length)] = value;
    ({ id } = await recordWriteOff(session, { customerId, date: formData.get("date"), reason: formData.get("reason"), amounts, clientKey: formData.get("clientKey") }));
  } catch (error) {
    return refusal("write off bad debt", error);
  }
  // The invoices written off leave the form, so the write-off itself is shown.
  redirect(`/recovery/write-offs/${id}`);
}

export async function undoWriteOffAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  try {
    const session = await requireCollections();
    await undoWriteOff(session, id, { date: formData.get("date"), reason: formData.get("reason") });
  } catch (error) {
    return refusal("undo bad debt write-off", error);
  }
  refresh();
  return { ok: true, message: "Undone. The invoices are owed again." };
}
