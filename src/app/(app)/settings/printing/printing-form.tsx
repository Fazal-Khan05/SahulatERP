"use client";

import { useEffect, useMemo, useState } from "react";
import { useFormAction } from "@/components/action-form";
import { Field } from "@/components/field";
import { Card } from "@/components/page-parts";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { pictureColour } from "@/lib/picture-colour";
import { cn } from "@/lib/utils";
import { MAX_SIGNATURES, PICTURE_MAX_BYTES, TEMPLATE_LABELS, accentOf, isColour, type Letterhead, type PrintSettings, type Template } from "@/modules/letterhead/rules";
import { SalesPrintSheet } from "@/modules/sales-print/html";
import { sampleInvoice } from "@/modules/sales-print/sample";
import { printView } from "@/modules/sales-print/view";
import { updatePrintSettingsAction } from "../actions";

// What the company prints on its documents and how its invoices look, with a sample invoice
// beside it that changes as the owner types. Nothing is kept until Save.

const ORDER: readonly Template[] = ["modern", "classic", "plain", "receipt"];
const filled = (value: string) => (value.trim() === "" ? null : value.trim());

type Props = { letterhead: Letterhead; saved: PrintSettings; logoUrl: string | null; taxRate: string | null; mayEdit: boolean };

function Area({ label, hint, ...input }: React.ComponentProps<"textarea"> & { label: string; name: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={input.name}>{label}</Label>
      <textarea
        id={input.name}
        {...input}
        className="w-full rounded-xl border border-input bg-card px-3.5 py-2.5 text-base outline-none focus-visible:border-[#818cf8] focus-visible:ring-4 focus-visible:ring-ring/15 md:text-sm"
      />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function PrintingForm({ letterhead, saved, logoUrl, taxRate, mayEdit }: Props) {
  const { state, ready, busy, run } = useFormAction(updatePrintSettingsAction);
  const [text, setText] = useState({
    address: saved.address ?? "",
    phones: saved.phones ?? "",
    email: saved.email ?? "",
    website: saved.website ?? "",
    licenceNumber: saved.licenceNumber ?? "",
    bankDetails: saved.bankDetails ?? "",
    terms: saved.terms ?? "",
  });
  const [signatures, setSignatures] = useState(Array.from({ length: MAX_SIGNATURES }, (_, index) => saved.signatures[index] ?? { name: "", label: "" }));
  const [template, setTemplate] = useState<Template>(saved.template);
  const [accent, setAccent] = useState(saved.accent);
  const [found, setFound] = useState<{ logoUrl: string; colour: string } | null>(null);
  // The saved colour as it is now: this form stays alive behind the other tabs, where the logo is changed.
  const logoAccent = saved.logoAccent ?? (found?.logoUrl === logoUrl ? (found?.colour ?? null) : null);
  const [showBalance, setShowBalance] = useState(saved.showPreviousBalance);
  const [picture, setPicture] = useState<{ file: File; address: string } | null>(null);
  const [removePicture, setRemovePicture] = useState(false);
  const [tooLarge, setTooLarge] = useState(false);
  // After a save the file box is made anew, empty: the picture is then the saved one.
  const [handled, setHandled] = useState(state);
  const [saves, setSaves] = useState(0);
  if (handled !== state) {
    setHandled(state);
    if (state.ok) {
      setPicture(null);
      setRemovePicture(false);
      setSaves((count) => count + 1);
    }
  }

  // A logo uploaded before colours were read from logos has none kept yet: read it now.
  useEffect(() => {
    if (!logoUrl || saved.logoAccent !== null) return;
    let here = true;
    void pictureColour(logoUrl).then((colour) => {
      if (here && colour) setFound({ logoUrl, colour });
    });
    return () => {
      here = false;
    };
  }, [logoUrl, saved.logoAccent]);

  const colour = accentOf({ accent, logoAccent });
  const type = (name: keyof typeof text) => ({ name, value: text[name], disabled: !mayEdit, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText((all) => ({ ...all, [name]: event.target.value })) });
  const sample = useMemo(() => sampleInvoice(taxRate), [taxRate]);
  const view = printView(showBalance ? sample : { ...sample, previousBalance: null }, {
    signatures: signatures.filter((line) => line.name.trim() !== "" || line.label.trim() !== ""),
    bankDetails: filled(text.bankDetails),
    terms: filled(text.terms),
  });
  const shown: Letterhead = {
    ...letterhead,
    template,
    accent: colour,
    address: filled(text.address),
    phones: filled(text.phones),
    email: filled(text.email),
    website: filled(text.website),
    licenceNumber: filled(text.licenceNumber),
  };
  const pictureUrl = removePicture ? null : (picture?.address ?? saved.pictureUrl);
  const roll = template === "receipt";
  const error = tooLarge ? "The second picture must be 256 KB or smaller." : state.error;

  return (
    <form
      className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
      onSubmit={(event) => {
        event.preventDefault();
        if (picture && picture.file.size > PICTURE_MAX_BYTES) return setTooLarge(true);
        setTooLarge(false);
        run(new FormData(event.currentTarget));
      }}
    >
      <div className="flex min-w-0 flex-col gap-6">
        <Card title="Invoice template">
          <fieldset disabled={!mayEdit} className="flex flex-col gap-5">
            <legend className="sr-only">Invoice template</legend>
            <div className="grid grid-cols-2 gap-3 max-[420px]:grid-cols-1">
              {ORDER.map((name) => (
                <label
                  key={name}
                  className={cn(
                    "flex cursor-pointer flex-col gap-0.5 rounded-xl border p-3.5 transition-colors has-focus-visible:ring-4 has-focus-visible:ring-ring/15",
                    template === name ? "border-primary bg-accent" : "border-input hover:bg-muted",
                  )}
                >
                  <span className="flex items-center gap-2 font-semibold">
                    <input type="radio" name="template" value={name} checked={template === name} onChange={() => setTemplate(name)} />
                    {TEMPLATE_LABELS[name].name}
                  </span>
                  <span className="text-xs text-muted-foreground">{TEMPLATE_LABELS[name].about}</span>
                </label>
              ))}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="colour">Colour</Label>
              <div className="flex flex-wrap items-center gap-3">
                <input id="colour" type="color" value={colour} onChange={(event) => isColour(event.target.value) && setAccent(event.target.value)} className="h-11 w-16 cursor-pointer rounded-xl border border-input bg-card p-1" />
                {accent !== null ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setAccent(null)}>
                    {logoAccent ? "Use the logo's colour" : "Use the standard colour"}
                  </Button>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground" data-testid="colour-from">
                {template === "plain" || roll
                  ? "This template prints in black and white. The colour is kept for the others."
                  : accent !== null
                    ? "Your own choice."
                    : logoAccent
                      ? "Taken from your logo."
                      : logoUrl
                        ? "Your logo has no strong colour, so this is the standard one."
                        : "The standard colour. Upload a logo under General and its colour is used."}
              </p>
              <input type="hidden" name="accent" value={accent ?? ""} />
              <input type="hidden" name="logoAccent" value={logoAccent ?? ""} />
            </div>
            <label className="flex items-start gap-2.5 text-sm">
              <input type="checkbox" name="showPreviousBalance" checked={showBalance} onChange={(event) => setShowBalance(event.target.checked)} className="mt-1" />
              <span>
                <span className="font-semibold">Show previous balance on invoices</span>
                <span className="block text-xs text-muted-foreground">What the customer owed before the invoice, and owes with it. People whose role cannot see customer balances print without it.</span>
              </span>
            </label>
          </fieldset>
        </Card>
        <Card title="Company details">
          <p className="mb-4 text-sm text-muted-foreground">Printed at the top of every document. All of it is optional: what you leave empty is left out.</p>
          <div className="flex flex-col gap-4">
            <Area label="Address" rows={2} maxLength={300} {...type("address")} />
            <Field label="Phone numbers" maxLength={120} {...type("phones")} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Email" type="email" maxLength={120} {...type("email")} />
              <Field label="Website" maxLength={120} {...type("website")} />
            </div>
            <Field label="Licence number" maxLength={60} {...type("licenceNumber")} />
            {letterhead.ntn || letterhead.strn ? (
              <p className="text-xs text-muted-foreground">
                {[letterhead.ntn ? `NTN ${letterhead.ntn}` : "", letterhead.strn ? `STRN ${letterhead.strn}` : ""].filter(Boolean).join(" and ")} from your company setup {letterhead.ntn && letterhead.strn ? "are" : "is"} printed too.
              </p>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="picture">Second picture</Label>
              {pictureUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- served per session by /branding, or a file just chosen
                <img src={pictureUrl} alt="Second picture" className="size-20 rounded-md border bg-card object-contain p-1" />
              ) : null}
              {mayEdit ? (
                <input
                  key={saves}
                  id="picture"
                  name="picture"
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    setTooLarge(false);
                    setPicture(file ? { file, address: URL.createObjectURL(file) } : null);
                  }}
                  className="text-sm file:mr-3 file:rounded-lg file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-semibold"
                />
              ) : null}
              <p className="text-xs text-muted-foreground">Such as your WhatsApp or WeChat code. PNG or JPEG, 256 KB or smaller.</p>
              {mayEdit && saved.pictureUrl && !picture ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="removePicture" checked={removePicture} onChange={(event) => setRemovePicture(event.target.checked)} />
                  Remove the second picture
                </label>
              ) : null}
            </div>
          </div>
        </Card>
        <Card title="On invoices, orders and quotations">
          <div className="flex flex-col gap-4">
            <Area label="Bank account details" rows={4} maxLength={600} hint="Where customers pay you. As many as 8 lines." {...type("bankDetails")} />
            <Area label="Terms and conditions" rows={4} maxLength={1500} {...type("terms")} />
            <fieldset className="flex flex-col gap-2" disabled={!mayEdit}>
              <legend className="mb-2 text-sm font-medium">Signature lines</legend>
              {signatures.map((line, index) => (
                <div key={index} className="grid grid-cols-2 gap-3">
                  {(["name", "label"] as const).map((part) => (
                    <Field
                      key={part}
                      id={`signature-${part}-${index}`}
                      name={part === "name" ? "signatureName" : "signatureLabel"}
                      label={`${part === "name" ? "Name" : "Label"} ${index + 1}`}
                      placeholder={part === "label" ? ["Review 01", "Review 02", "Approved"][index] : undefined}
                      maxLength={part === "name" ? 60 : 40}
                      value={line[part]}
                      onChange={(event) => setSignatures((all) => all.map((other, at) => (at === index ? { ...other, [part]: event.target.value } : other)))}
                    />
                  ))}
                </div>
              ))}
            </fieldset>
          </div>
        </Card>
        {error ? (
          <p role="alert" data-testid="form-error" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {state.message && !tooLarge ? (
          <p role="status" className="text-sm text-muted-foreground">
            {state.message}
          </p>
        ) : null}
        {mayEdit ? (
          <Button type="submit" disabled={!ready || busy} className="self-start">
            {busy ? "Working…" : "Save"}
          </Button>
        ) : null}
      </div>
      <section aria-label="Preview" className="min-w-0 xl:sticky xl:top-6">
        <p className="mb-2 text-sm text-muted-foreground">Preview, with a made-up invoice</p>
        <div className="@container surface overflow-hidden bg-[#e9ecf5] p-4 max-sm:p-2">
          {/* The page at its real width, drawn smaller to fit: 794 px is A4 and 304 px is 80 mm. */}
          <div inert data-testid="template-preview" className={cn("mx-auto bg-white shadow-sm", roll ? "w-[304px] p-4" : "w-[794px] p-10 [zoom:0.4] @md:[zoom:0.55] @lg:[zoom:0.65] @2xl:[zoom:0.8]")}>
            <SalesPrintSheet view={view} letterhead={taxRate !== null ? shown : { ...shown, strn: null }} pictures={{ logoUrl, pictureUrl }} />
          </div>
        </div>
      </section>
    </form>
  );
}
