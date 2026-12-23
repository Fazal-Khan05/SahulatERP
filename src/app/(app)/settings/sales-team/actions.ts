"use server";

import { refresh } from "next/cache";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { addSalesPerson, renameSalesPerson, setSalesPersonOffered } from "@/modules/sales-team/commands";

// The sales team by code and name. The company comes from the verified session; ids arrive bound to
// the action and are checked again by the command and the database.

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

export async function addSalesPersonAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    const { code } = await addSalesPerson(session, { code: formData.get("code"), name: formData.get("name") });
    refresh();
    return { ok: true, message: `Added as ${code}. They can be chosen on a sale now.` };
  } catch (error) {
    return refusal("add salesperson", error);
  }
}

export async function renameSalesPersonAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await renameSalesPerson(session, id, { code: formData.get("code"), name: formData.get("name") });
    refresh();
    return { message: "Saved." };
  } catch (error) {
    return refusal("rename salesperson", error);
  }
}

export async function offerSalesPersonAction(id: string, active: boolean): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setSalesPersonOffered(session, id, active === true);
    refresh();
    return {};
  } catch (error) {
    return refusal("offer salesperson", error);
  }
}
