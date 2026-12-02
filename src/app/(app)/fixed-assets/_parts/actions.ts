"use server";

import { refresh } from "next/cache";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { addCategory, addUsualCategories, cancelRun, disposeAsset, registerAsset, removeAsset, runDepreciation } from "@/modules/fixed-assets/commands";

// Fixed assets (batch G). The company always comes from the verified session, never from the
// form; ids arrive bound to the action and are checked again in the command.

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

export async function addCategoryAction(_: FormState, formData: FormData): Promise<FormState> {
  try {
    await addCategory(await requireTenant(), {
      name: formData.get("name"),
      costAccountId: formData.get("costAccountId"),
      accumulatedAccountId: formData.get("accumulatedAccountId"),
      expenseAccountId: formData.get("expenseAccountId"),
    });
  } catch (error) {
    return refusal("add fixed asset category", error);
  }
  refresh();
  return { ok: true, message: "Added." };
}

export async function addUsualCategoriesAction(): Promise<FormState> {
  let added: number;
  try {
    added = await addUsualCategories(await requireTenant());
  } catch (error) {
    return refusal("add usual fixed asset categories", error);
  }
  refresh();
  return added > 0 ? { ok: true, message: `Added ${added}.` } : { error: "None added: the standard chart's accounts are not there, or the categories already are." };
}

export async function registerAssetAction(_: FormState, formData: FormData): Promise<FormState> {
  let id: string;
  try {
    id = await registerAsset(await requireTenant(), {
      sourceJournalId: formData.get("sourceJournalId"),
      categoryId: formData.get("categoryId"),
      name: formData.get("name"),
      branchId: formData.get("branchId"),
      boughtOn: formData.get("boughtOn"),
      cost: formData.get("cost"),
      lifeMonths: formData.get("lifeMonths"),
      residual: formData.get("residual"),
      depreciationBefore: formData.get("depreciationBefore"),
      clientKey: formData.get("clientKey"),
    });
  } catch (error) {
    return refusal("register fixed asset", error);
  }
  return { location: `/fixed-assets/${id}` };
}

export async function removeAssetAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  try {
    await removeAsset(await requireTenant(), id, formData.get("reason"));
  } catch (error) {
    return refusal("remove fixed asset", error);
  }
  refresh();
  return { ok: true, message: "Taken off the register." };
}

export async function disposeAssetAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  let number: string;
  try {
    number = await disposeAsset(await requireTenant(), id, {
      date: formData.get("date"),
      kind: formData.get("kind"),
      proceeds: formData.get("proceeds"),
      moneyAccountId: formData.get("moneyAccountId"),
      memo: formData.get("memo"),
      clientKey: formData.get("clientKey"),
    });
  } catch (error) {
    return refusal("dispose of fixed asset", error);
  }
  refresh();
  return { ok: true, message: `Recorded as ${number}.` };
}

export async function runDepreciationAction(_: FormState, formData: FormData): Promise<FormState> {
  let number: string;
  try {
    number = await runDepreciation(await requireTenant(), formData.get("month"));
  } catch (error) {
    return refusal("run depreciation", error);
  }
  refresh();
  return { ok: true, message: `Posted as ${number}.` };
}

export async function cancelRunAction(id: string, _: FormState, formData: FormData): Promise<FormState> {
  try {
    await cancelRun(await requireTenant(), id, formData.get("reason"));
  } catch (error) {
    return refusal("cancel depreciation run", error);
  }
  refresh();
  return { ok: true, message: "Cancelled." };
}
