"use client";

import { useEffect, useRef, useState } from "react";
import { useFormAction, type FormAction } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { shrinkPhoto } from "../../daily-expenses/_parts/shrink-photo";

/** Takes the photo of a signed receipt, from the camera or the files, and makes it smaller before it is sent. */
export function ReceiptPhotoForm({ action, replaces, accept, longerSide, maxBytes }: { action: FormAction; replaces: boolean; accept: string; longerSide: number; maxBytes: number }) {
  const { state, ready, busy, run } = useFormAction(action);
  const [problem, setProblem] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  // What the last answer said is about the photo sent then, not one chosen since.
  const [chosenSince, setChosenSince] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) form.current?.reset();
  }, [state]);
  const error = problem ?? (chosenSince ? null : state.error);
  return (
    <form
      ref={form}
      aria-label="Signed receipt photo"
      onSubmit={async (event) => {
        event.preventDefault();
        const chosen = new FormData(event.currentTarget).get("photo");
        if (!(chosen instanceof File) || chosen.size === 0) return;
        if (chosen.type === "application/pdf") return setProblem("Use a photo, JPG or PNG. A PDF is not taken here.");
        setPreparing(true);
        const photo = await shrinkPhoto(chosen, { longerSide, always: true }).catch(() => null);
        setPreparing(false);
        if (photo === null) return setProblem("This photo cannot be read. Take it again, or use another JPG or PNG.");
        if (photo.size > maxBytes) return setProblem("The photo must be 4 MB or smaller.");
        setProblem(null);
        setChosenSince(false);
        const data = new FormData();
        data.set("photo", photo);
        run(data);
      }}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="receipt-photo">{replaces ? "Another photo" : "Photo of the signed receipt"}</Label>
        <input
          id="receipt-photo"
          name="photo"
          type="file"
          required
          accept={accept}
          onChange={() => {
            setProblem(null);
            setChosenSince(true);
          }}
          className="w-full text-sm file:mr-3 file:rounded-lg file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-semibold"
        />
        <p className="text-xs text-muted-foreground">Take it with your phone or pick a JPG or PNG. It is made smaller before it is sent. A PDF is not taken: photograph the paper instead.</p>
      </div>
      {error ? (
        <p role="alert" data-testid="form-error" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {state.message && !error && !chosenSince && replaces ? (
        <p role="status" className="text-sm text-muted-foreground">
          {state.message}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="outline" disabled={!ready || busy || preparing}>
          {busy || preparing ? "Working…" : replaces ? "Replace the photo" : "Keep this photo"}
        </Button>
      </div>
    </form>
  );
}
