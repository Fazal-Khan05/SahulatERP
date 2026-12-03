"use client";

import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import type { FormState } from "@/lib/form-state";
import { cn } from "@/lib/utils";

export type FormAction<S extends FormState = FormState> = (state: S, formData: FormData) => Promise<S>;

const noSubscription = () => () => {};
const DEFAULT_MAX_UPLOAD_BYTES = 900 * 1024;

/**
 * Runs a server action for a form. Follows the action's `location` with a full page load, and
 * reports `ready` only once the page is interactive, so a form is never sent before this code
 * can handle its answer.
 */
export function useFormAction<S extends FormState = FormState>(action: FormAction<S>) {
  const [state, dispatch, pending] = useActionState(action, {} as Awaited<S>);
  const ready = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

  useEffect(() => {
    if (state.location) window.location.assign(state.location);
  }, [state]);

  return {
    state,
    ready,
    busy: pending || Boolean(state.location),
    run: (data: FormData) => startTransition(() => dispatch(data)),
  };
}

type Props = {
  action: FormAction;
  submitLabel: string;
  children?: React.ReactNode;
  className?: string;
  /** For a button that sits in a row, such as Sign out. */
  compact?: boolean;
  /** The largest file this form may send. Larger ones are refused before anything is sent. */
  maxUploadBytes?: number;
  /** Extra classes for the submit button, such as on the dark side menu. */
  buttonClassName?: string;
  /** A picture before the submit button's words. */
  buttonIcon?: React.ReactNode;
};

/**
 * A form bound to a server action. Shows the action's error or note, keeps what was typed when
 * the action refuses, and clears the fields when it succeeds.
 */
export function ActionForm({
  action,
  submitLabel,
  children,
  className,
  compact = false,
  maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
  buttonClassName,
  buttonIcon,
}: Props) {
  const { state, ready, busy, run } = useFormAction(action);
  const form = useRef<HTMLFormElement>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const error = tooLarge ? "That file is too large to upload." : state.error;

  useEffect(() => {
    if (state.ok) form.current?.reset();
  }, [state]);

  return (
    <form
      ref={form}
      // Submitting by hand stops React from clearing the fields when the action returns an error.
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        // A request body over the server's limit never reaches the action; refuse it here.
        const oversized = [...data.values()].some((value) => value instanceof File && value.size > maxUploadBytes);
        setTooLarge(oversized);
        if (!oversized) run(data);
      }}
      className={cn(compact ? "flex flex-wrap items-center gap-2" : "flex flex-col gap-4", className)}
    >
      {children}
      {error ? (
        <p
          role="alert"
          data-testid="form-error"
          className={cn(
            "rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-destructive animate-in fade-in-0 slide-in-from-top-1 duration-200",
            compact && "order-last basis-full",
          )}
        >
          {error}
        </p>
      ) : null}
      {state.message ? (
        <p role="status" className="text-sm text-muted-foreground">
          {state.message}
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={!ready || busy}
        variant={compact ? "outline" : "default"}
        size={compact ? "sm" : "default"}
        className={cn(compact ? undefined : "self-start", buttonClassName)}
      >
        {buttonIcon}
        {busy && !compact ? "Working…" : submitLabel}
      </Button>
    </form>
  );
}
