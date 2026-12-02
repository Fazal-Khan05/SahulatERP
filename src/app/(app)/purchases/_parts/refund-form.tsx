"use client";

import Decimal from "decimal.js";
import { useState } from "react";
import { useFormAction, type FormAction } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatAmount } from "@/lib/money";

type Choice = { id: string; label: string };
/** Something the supplier holds of the company's, with a box for how much of it came back. */
export type SourceRow = { kind: "payment" | "return"; id: string; number: string; date: string; left: string; amount: string };

const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
const PLAIN = /^\d+(\.\d+)?$/;
const money = (typed: string) => (PLAIN.test(typed.trim()) ? new Decimal(typed.trim()) : new Decimal(0));

/**
 * The form of money back from a supplier: the day, the cash or bank account it came into, and how
 * much came back of each payment made ahead and each return's credit. The total is their sum.
 * The server reads and checks everything again.
 */
export function RefundForm({ action, accounts, sources, today }: { action: FormAction; accounts: Choice[]; sources: SourceRow[]; today: string }) {
  const { state, ready, busy, run } = useFormAction(action);
  const [rows, setRows] = useState<SourceRow[]>(sources);
  const total = rows.reduce((sum, row) => sum.plus(money(row.amount)), new Decimal(0));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        run(new FormData(event.currentTarget));
      }}
      className="flex flex-col gap-5"
    >
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="date">Came back on</Label>
          <Input id="date" name="date" type="date" defaultValue={today} required />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="accountId">Into</Label>
          <select id="accountId" name="accountId" defaultValue={accounts.length === 1 ? accounts[0].id : ""} required className={SELECT}>
            <option value="">Choose a cash or bank account</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="reference">Cheque number or bank reference</Label>
          <Input id="reference" name="reference" maxLength={60} autoComplete="off" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="note">Note</Label>
          <Input id="note" name="note" maxLength={500} autoComplete="off" />
        </div>
      </div>
      <div className="overflow-x-auto">
        <table aria-label="What the supplier holds" className="w-full min-w-[560px] text-left text-sm">
          <thead className="border-b text-muted-foreground">
            <tr>
              <th className="py-2 pr-4 font-medium">Payment or return</th>
              <th className="py-2 pr-4 font-medium">Date</th>
              <th className="py-2 pr-4 text-right font-medium">Left with the supplier</th>
              <th className="w-36 py-2 text-right font-medium">Came back</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row, index) => (
              <tr key={`${row.kind}-${row.id}`}>
                <td className="py-1 pr-4 font-medium whitespace-nowrap">
                  {row.number} <span className="font-normal text-muted-foreground">{row.kind === "payment" ? "paid ahead" : "goods sent back"}</span>
                </td>
                <td className="py-1 pr-4 whitespace-nowrap">{row.date}</td>
                <td className="py-1 pr-4 text-right tabular-nums" data-testid={`left-${index + 1}`}>
                  {formatAmount(new Decimal(row.left))}
                </td>
                <td className="py-1">
                  <input type="hidden" name="sourceKind" value={row.kind} />
                  <input type="hidden" name="sourceId" value={row.id} />
                  <Input
                    name="sourceAmount"
                    aria-label={`Came back, line ${index + 1}`}
                    value={row.amount}
                    onChange={(event) => setRows((all) => all.map((other) => (other.kind === row.kind && other.id === row.id ? { ...other, amount: event.target.value } : other)))}
                    inputMode="decimal"
                    autoComplete="off"
                    className="text-right tabular-nums"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm">
        Money back in all: <span className="font-semibold tabular-nums" data-testid="refund-total">{formatAmount(total)}</span>
      </p>
      {state.error ? (
        <p role="alert" data-testid="form-error" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" disabled={!ready || busy} className="self-start">
        {busy ? "Working…" : "Record the money back"}
      </Button>
    </form>
  );
}
