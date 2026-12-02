"use server";

import { refresh } from "next/cache";
import { requireTenant } from "@/lib/auth/session";
import { UserError, logFailure } from "@/lib/errors";
import type { FormState } from "@/lib/form-state";
import { setPeriodLocked } from "@/modules/numbering/commands";
import { closeYear, undoYearClose } from "@/modules/period-close/commands";

// Period close (batch G). The company always comes from the verified session, never from the form;
// the ids arrive bound to the action and are checked again in the command.

function refusal(context: string, error: unknown): FormState {
  if (error instanceof UserError) return { error: error.message };
  logFailure(context, error);
  return { error: "That did not work. Please try again." };
}

export async function lockMonthAction(periodId: string, locked: boolean): Promise<FormState> {
  try {
    await setPeriodLocked(await requireTenant(), periodId, locked === true);
  } catch (error) {
    return refusal("lock month from period close", error);
  }
  refresh();
  return { ok: true, message: locked ? "Locked." : "Unlocked." };
}

export async function closeYearAction(yearStart: string): Promise<FormState> {
  let number: string;
  try {
    number = await closeYear(await requireTenant(), yearStart);
  } catch (error) {
    return refusal("close year", error);
  }
  refresh();
  return { ok: true, message: `Closed: ${number}.` };
}

export async function undoYearCloseAction(yearStart: string, _: FormState, formData: FormData): Promise<FormState> {
  try {
    await undoYearClose(await requireTenant(), yearStart, formData.get("reason"));
  } catch (error) {
    return refusal("undo year close", error);
  }
  refresh();
  return { ok: true, message: "The close is undone." };
}
