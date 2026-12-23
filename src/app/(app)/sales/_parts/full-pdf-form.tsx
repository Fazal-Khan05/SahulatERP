"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Period = { label: string; from: string; to: string };
const BOX = "flex items-start gap-2.5 text-sm";

/**
 * What goes into the one PDF for the customer. It is asked for with an ordinary GET, so the
 * browser downloads it as it does any other PDF. `periods` is null for someone who may not hand
 * out the customer's ledger.
 */
export function FullPdfForm({ invoiceId, periods, hasReceipt }: { invoiceId: string; periods: Period[] | null; hasReceipt: boolean }) {
  const month = periods?.[1];
  const [invoice, setInvoice] = useState(true);
  const [ledger, setLedger] = useState(true);
  const [receipt, setReceipt] = useState(true);
  const [from, setFrom] = useState(month?.from ?? "");
  const [to, setTo] = useState(month?.to ?? "");
  const withLedger = periods !== null && ledger;
  const nothing = !invoice && !withLedger && !(hasReceipt && receipt);
  return (
    <form method="get" action={`/print/sales/${invoiceId}/full`} aria-label="Full PDF" className="flex flex-col gap-3">
      <label className={BOX}>
        <input type="checkbox" name="part" value="invoice" checked={invoice} onChange={(event) => setInvoice(event.target.checked)} className="mt-1" />
        This invoice
      </label>
      {periods ? (
        <div className="flex flex-col gap-3">
          <label className={BOX}>
            <input type="checkbox" name="part" value="ledger" checked={ledger} onChange={(event) => setLedger(event.target.checked)} className="mt-1" />
            The customer&apos;s ledger, with the balance brought forward
          </label>
          {ledger ? (
            <div className="flex flex-wrap items-end gap-3 pl-6">
              <div className="flex flex-col gap-2">
                <Label htmlFor="full-from">Ledger from</Label>
                <Input id="full-from" name="from" type="date" required value={from} onChange={(event) => setFrom(event.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="full-to">Ledger to</Label>
                <Input id="full-to" name="to" type="date" required value={to} onChange={(event) => setTo(event.target.value)} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {periods.map((period) => (
                  <Button
                    key={period.label}
                    type="button"
                    size="sm"
                    variant={period.from === from && period.to === to ? "secondary" : "ghost"}
                    onClick={() => {
                      setFrom(period.from);
                      setTo(period.to);
                    }}
                  >
                    {period.label}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <label className={hasReceipt ? BOX : `${BOX} text-muted-foreground`}>
        <input type="checkbox" name="part" value="receipt" checked={hasReceipt && receipt} disabled={!hasReceipt} onChange={(event) => setReceipt(event.target.checked)} className="mt-1" />
        {hasReceipt ? "The signed delivery receipt" : "The signed delivery receipt (none uploaded yet)"}
      </label>
      <div>
        <Button type="submit" disabled={nothing}>
          Download full PDF
        </Button>
      </div>
    </form>
  );
}
