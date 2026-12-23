"use server";

import { refresh } from "next/cache";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { objectStore } from "@/lib/storage";
import { keepDeliveryReceipt, removeDeliveryReceipt } from "@/modules/delivery-receipts/commands";
import { FILE_MAX_BYTES } from "@/modules/files/rules";

// The signed receipt of a delivery. The company always comes from the verified session, never
// from the form; ids arrive bound to the action and are checked again in the command and by the
// database.

async function requireSales() {
  const session = await requireTenant();
  if (!session.modules.sales) throw new UserError("Sales is switched off for this company.");
  return session;
}

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

export async function keepReceiptAction(documentId: string, _: FormState, formData: FormData): Promise<FormState> {
  const photo = formData.get("photo");
  if (!(photo instanceof File) || photo.size === 0) return { error: "Choose the photo of the signed receipt." };
  if (photo.size > FILE_MAX_BYTES) return { error: "The photo must be 4 MB or smaller." };
  try {
    const session = await requireSales();
    await keepDeliveryReceipt(session, await objectStore(), documentId, { name: photo.name, bytes: new Uint8Array(await photo.arrayBuffer()) });
  } catch (error) {
    return refusal("keep signed receipt", error);
  }
  refresh();
  return { ok: true, message: "The photo is kept." };
}

export async function removeReceiptAction(documentId: string, receiptId: string, _: FormState, _data: FormData): Promise<FormState> {
  void _data;
  try {
    await removeDeliveryReceipt(await requireSales(), documentId, receiptId);
  } catch (error) {
    return refusal("remove signed receipt", error);
  }
  refresh();
  return { ok: true };
}
