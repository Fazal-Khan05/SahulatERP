# Batch D: money paid back to a customer, and bad debts written off (2026-12-02; not a numbered step of the plan)

Two customer-side gaps found comparing the product with Fast Accounts. Version 1.9.

## What it does

- **Refunds** (Collections, Refunds; and "Pay money back" on a customer's Collections page and on
  the customer's own page). Money paid back to a customer out of cash or a bank account, against
  their credit: an advance not used, an overpayment, or a credit note's credit after the invoice
  was paid. The form shows the credit, source by source, and is refused above it. Numbered
  CR-2627-00001. Cancelled with a reason, by a reversal.
- **Bad debts** (Collections, Bad debts; and "Write off a bad debt" on the same two pages). The
  owner or an accountant writes off all or part of what a customer owes on one or more invoices
  (or opening balances), with a reason. Numbered BD-2627-00001. The invoices leave the overdue
  list and the aged receivables; the customer statement shows it. Undone with a reason, by a
  reversal; the invoices are then owed again and money that comes in is a normal receipt.

## In the database (migration 0050_customer_refunds_write_offs, track A, error codes SE150 to SE158)

The coordinator fixed this batch's number at 0051. On this branch it is 0050, because main ends at
0049 and `npm run check` refuses a gap; renumber it with `db:set-aside` / `db:put-back` at merge
if batch C's 0050 goes in first.

- Tables `customer_refunds`, `customer_refund_sources` (whose credit each refund used),
  `bad_debt_write_offs`, `bad_debt_write_off_lines`; written only by the database's functions,
  read under row-level security by the owner, an accountant and the auditor who work in every
  branch.
- Refund: debit Advances from customers (the customer), credit the cash or bank account.
  Write-off: debit Bad debts (5340, new, given to every company), credit Trade receivables (the
  customer), a line for each invoice; one journal, in the invoices' branch when they share one.
- Rewritten with one more term and nothing else: `app.receivable_items` (this track's, 0025) and
  `app.receivables_open_all` (joint, 0043; "builds on" line added). Every reader of "what is
  still owed" asks these two, so receipts, credit notes, the overdue list, the ageing, Home and
  the data-import check all see a write-off.
- Five guards of this migration's own: credit paid back is never also set against an invoice
  (on `receipt_allocations` and `credit_note_allocations`); a receipt whose money was paid back
  is not cancelled or bounced until the refund is cancelled (on `receipts`); and while a
  write-off stands, no credit note is posted for its invoice (on `sales_documents`) and the
  opening balances it names are not reversed (on `opening_entries`).
- A credit note's credit is offered for refund only once its invoice is settled by money in hand
  (cash, bank, a cleared cheque, or its own credit notes): the test commission uses.
- One independent review of the migration (2026-12-02) found the two write-off guards and the
  cheque rule above missing; all three are in, with tests. Left as is: a refund and a receipt
  being cancelled for the same customer at the very same moment can stop one of them with a
  database "deadlock" error; nothing is half-written, and trying again works.
- A reversal carries its document's number and what became of it ("CR-2627-00001 cancelled",
  "BD-2627-00001 undone"): a journal number is unique in a company, and the statement uses it to
  say "Refund cancelled" / "Write-off undone".

## Commission

A write-off never releases commission. Commission is released only by money that came in
(`app.commission_collected`: posted cash and bank receipts, cleared cheques, and credit from
another invoice's credit note); a write-off is none of these and the migration does not touch
commission at all. Commission already accrued on the written-off part stays earned but
unreleased: it is never approved or paid unless the write-off is undone and the customer pays.
Tested: 10,000 invoice, 2% = 200; 4,000 paid releases 80; writing off 6,000 releases nothing;
undone and paid, all 200 is released. A part write-off of 2,000 on 5,000 with 3,000 paid
releases 60 of 100.

That unreleased commission stays in Commission payable in the books. See below.

## Sales tax

The whole amount written off, sales tax included, goes to Bad debts. The output tax already
declared on the invoice is not touched: Pakistan's Sales Tax Act has no general bad-debt relief,
so the safe treatment is that the tax stays declared. Each write-off line keeps the share of its
amount that was sales tax (and further and extra tax), and the write-off's page says "Of this,
Rs X was sales tax on the invoices. It stays as declared; ask your tax adviser."

## Decided for Fazal, to confirm

1. **Who:** refunds and write-offs are done by the owner or an accountant who work in every
   branch; the auditor reads them; recovery officers and sales managers do not see them.
2. **Tax on a written-off invoice stays declared.** The full amount (tax included) is the bad
   debt. Ask the tax adviser whether any of it can be claimed back.
3. **Commission on a written-off amount is held, not cancelled.** It is never paid on money
   that did not come in, but it stays in Commission payable. If you would rather it be taken out
   of the books (and out of the salesperson's earned figure) when the debt is written off, say so:
   that is a change to the commission step, not this one.
4. **A cheque counts towards a refund only once it has cleared.** A cheque still in hand or
   deposited cannot be paid back.
5. **A refund uses the oldest credit first.** It is not chosen by hand.
6. **A receipt whose money was paid back cannot be cancelled or bounced** until the refund is
   cancelled first. A cheque that bounces after being refunded needs both steps.
7. **Aged receivables list only what customers owe.** A customer's credit, and a refund of it,
   show on the customer statement, not in the ageing.
8. **A write-off does not check the customer's credit.** If the customer has an advance or a
   credit note, set it against the invoice first; the write-off form does not do this for you.
9. **Goods cannot come back on a written-off invoice** while the write-off stands: undo the
   write-off, post the credit note, then write off what is still owed.
10. **A credit note's credit is paid back only once its invoice was paid with money in hand.**
    If the invoice was paid by a cheque that has not cleared, wait for it to clear.

## For later

- A customer's opening credit (an opening balance that was a credit) is not offered for refund.
- No print or PDF of a refund or a write-off yet.
- A refunds/write-offs report on the Reports page.

## For the tax adviser

- Is any relief available on output tax already declared on an invoice that is written off as
  a bad debt (Sales Tax Act 1990)? The product keeps the tax as declared.
- Income tax: a bad debt is deductible under section 29 of the Income Tax Ordinance only under its
  conditions (the debt was earlier taken into income, and is written off in the accounts). The
  write-off records the reason and the date for this.
