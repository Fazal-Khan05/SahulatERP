"use server";

import { refresh } from "next/cache";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { objectStore } from "@/lib/storage";
import { addCurrency, setBaseCurrency, setRate } from "@/modules/currencies/commands";
import { uploadFile } from "@/modules/files/commands";
import { FILE_MAX_BYTES } from "@/modules/files/rules";
import { updatePrintSettings } from "@/modules/letterhead/commands";
import { MAX_SIGNATURES, PICTURE_MAX_BYTES } from "@/modules/letterhead/rules";
import { openFiscalYear, setPeriodLocked } from "@/modules/numbering/commands";
import { addTaxCategory, setTaxRate, setWithholdingRate } from "@/modules/tax/commands";
import { createWarehouse } from "@/modules/warehouses/commands";
import { changeMember, createBranch, inviteMember, setMemberAccess, setMemberActive, setModuleEnabled, updateBranding } from "@/modules/tenant/commands";
import { LOGO_MAX_BYTES } from "@/modules/tenant/rules";

// The company always comes from the verified session, never from the form.

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

export async function createBranchAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await createBranch(session, formData.get("name"));
  } catch (error) {
    return refusal("create branch", error);
  }
  refresh();
  return { ok: true };
}

/** The area choices of a form: its fields named "area-sales", "area-payroll" and so on. */
function areaChoicesOf(formData: FormData): Record<string, unknown> {
  return Object.fromEntries([...formData].filter(([name]) => name.startsWith("area-")).map(([name, value]) => [name.slice("area-".length), value]));
}

/** Saves what one person may see and do. The person and the role shown come bound to the action. */
export async function setMemberAccessAction(userId: string, role: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setMemberAccess(session, { userId, role, choices: areaChoicesOf(formData), mayInvite: formData.get("mayInvite") === "on" });
  } catch (error) {
    return refusal("change permissions", error);
  }
  refresh();
  return { message: "Saved. It applies from the person's next click." };
}

export async function inviteMemberAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await inviteMember(session, {
      email: formData.get("email"),
      role: formData.get("role"),
      branchIds: formData.get("scope") === "all" ? null : formData.getAll("branchIds"),
      choices: areaChoicesOf(formData),
    });
  } catch (error) {
    return refusal("invite member", error);
  }
  refresh();
  return { ok: true, message: "Invitation recorded. It is sent the next time invitations are sent out." };
}

/** Saves a member's new role and branches. The member comes bound to the action, never from the form. */
export async function changeMemberAction(userId: string, _: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await changeMember(session, {
      userId,
      role: formData.get("role"),
      branchIds: formData.get("scope") === "all" ? null : formData.getAll("branchIds"),
    });
  } catch (error) {
    return refusal("change member", error);
  }
  refresh();
  return { message: "Saved. It applies from the member's next click." };
}

/** Deactivates a member (`active` false) or lets them back in. */
export async function setMemberActiveAction(userId: string, active: boolean): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setMemberActive(session, userId, active);
  } catch (error) {
    return refusal(active ? "reactivate member" : "deactivate member", error);
  }
  refresh();
  return {};
}

export async function updateBrandingAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  const file = formData.get("logo");
  let logo: Uint8Array | null | undefined;
  if (formData.get("removeLogo") === "on") {
    logo = null;
  } else if (file instanceof File && file.size > 0) {
    if (file.size > LOGO_MAX_BYTES) return { error: "The logo must be 256 KB or smaller." };
    logo = new Uint8Array(await file.arrayBuffer());
  }
  try {
    await updateBranding(session, { productName: formData.get("productName"), logo, logoAccent: formData.get("logoAccent") });
  } catch (error) {
    return refusal("update settings", error);
  }
  refresh();
  return { ok: true, message: "Saved." };
}

/** What the company prints on its documents, and how its invoices look. */
export async function updatePrintSettingsAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  const file = formData.get("picture");
  let picture: Uint8Array | null | undefined;
  if (formData.get("removePicture") === "on") {
    picture = null;
  } else if (file instanceof File && file.size > 0) {
    if (file.size > PICTURE_MAX_BYTES) return { error: "The second picture must be 256 KB or smaller." };
    picture = new Uint8Array(await file.arrayBuffer());
  }
  const typed = (name: string) => String(formData.get(name) ?? "");
  const names = formData.getAll("signatureName");
  const labels = formData.getAll("signatureLabel");
  try {
    await updatePrintSettings(session, {
      ...Object.fromEntries(["address", "phones", "email", "website", "licenceNumber", "bankDetails", "terms", "template", "accent", "logoAccent"].map((name) => [name, typed(name)])),
      signatures: Array.from({ length: Math.min(MAX_SIGNATURES, Math.max(names.length, labels.length)) }, (_, index) => ({ name: String(names[index] ?? ""), label: String(labels[index] ?? "") })),
      showPreviousBalance: formData.get("showPreviousBalance") === "on",
      picture,
    });
  } catch (error) {
    return refusal("update print settings", error);
  }
  refresh();
  return { ok: true, message: "Saved. Documents print this way from now on." };
}

export async function setModuleAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setModuleEnabled(session, formData.get("module"), formData.get("enabled") === "true");
  } catch (error) {
    return refusal("switch module", error);
  }
  refresh();
  return {};
}

export async function uploadFileAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a file." };
  if (file.size > FILE_MAX_BYTES) return { error: "The file must be 4 MB or smaller." };
  try {
    await uploadFile(session, await objectStore(), { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  } catch (error) {
    return refusal("upload file", error);
  }
  refresh();
  return { ok: true, message: "Added." };
}

export async function setBaseCurrencyAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setBaseCurrency(session, { code: formData.get("code"), name: formData.get("name") });
  } catch (error) {
    return refusal("set base currency", error);
  }
  refresh();
  return { ok: true };
}

export async function addCurrencyAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await addCurrency(session, { code: formData.get("code"), name: formData.get("name") });
  } catch (error) {
    return refusal("add currency", error);
  }
  refresh();
  return { ok: true, message: "Added." };
}

export async function setRateAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setRate(session, {
      currencyId: formData.get("currencyId"),
      date: formData.get("date"),
      rate: formData.get("rate"),
      source: formData.get("source"),
    });
  } catch (error) {
    return refusal("set rate", error);
  }
  refresh();
  return { ok: true, message: "Saved." };
}

export async function addTaxCategoryAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await addTaxCategory(session, {
      name: formData.get("name"),
      kind: formData.get("kind"),
      sroScheduleNo: formData.get("sroScheduleNo"),
      sroItemSerial: formData.get("sroItemSerial"),
      effectiveFrom: formData.get("effectiveFrom"),
      rate: formData.get("rate"),
      furtherTaxRate: formData.get("furtherTaxRate"),
      legalReference: formData.get("legalReference"),
    });
  } catch (error) {
    return refusal("add tax category", error);
  }
  refresh();
  return { ok: true, message: "Added." };
}

export async function setTaxRateAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setTaxRate(session, {
      categoryId: formData.get("categoryId"),
      effectiveFrom: formData.get("effectiveFrom"),
      rate: formData.get("rate"),
      furtherTaxRate: formData.get("furtherTaxRate"),
      legalReference: formData.get("legalReference"),
    });
  } catch (error) {
    return refusal("set tax rate", error);
  }
  refresh();
  return { ok: true, message: "Saved." };
}

export async function setWithholdingRateAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setWithholdingRate(session, {
      code: formData.get("code"),
      effectiveFrom: formData.get("effectiveFrom"),
      rate: formData.get("rate"),
      rateNonAtl: formData.get("rateNonAtl"),
      legalReference: formData.get("legalReference"),
    });
  } catch (error) {
    return refusal("set withholding rate", error);
  }
  refresh();
  return { ok: true, message: "Saved." };
}

export async function createWarehouseAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await createWarehouse(session, { name: formData.get("name"), branchId: formData.get("branchId") });
  } catch (error) {
    return refusal("create warehouse", error);
  }
  refresh();
  return { ok: true };
}

export async function openFiscalYearAction(_: FormState, formData: FormData): Promise<FormState> {
  const session = await requireTenant();
  try {
    await openFiscalYear(session, { month: formData.get("month"), year: formData.get("year") });
  } catch (error) {
    return refusal("open fiscal year", error);
  }
  refresh();
  return { ok: true };
}

/** Locks or unlocks a period. The period and the direction are bound to the action; the command checks both. */
export async function setPeriodLockedAction(periodId: string, locked: boolean): Promise<FormState> {
  const session = await requireTenant();
  try {
    await setPeriodLocked(session, periodId, locked === true);
  } catch (error) {
    return refusal("lock period", error);
  }
  refresh();
  return {};
}
