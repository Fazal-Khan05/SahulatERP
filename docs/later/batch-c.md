# Batch C: the supplier side

Migration `0050_supplier_side` (track B). Three things Fast Accounts has that SahulatERP lacked,
and one broken link:

1. **Cheques issued to suppliers** (Fast Accounts' "Post Dated Cheque Issued"). A supplier
   payment can be paid by cheque: drawn on one of the company's bank accounts, with the cheque's
   number and the date written on it. Purchases, Cheques issued lists them by that date, with
   filters (status, supplier, dates), and marks each cleared (on a day) or stopped (with a reason).
2. **Money back from a supplier** (Purchases, Money back; number `RS-2627-00001`): what is left of
   a payment made ahead, or of a return's credit, paid back into cash or a bank account. Cancelled
   by reversal.
3. **Paying a bill brought in with the opening balances**: the payment form lists the supplier's
   opening bills beside its other bills; a payment's advance can be set against them later too.
   Aged payables and the supplier statement show them paid.
4. Cash and bank, Accounts: each account's link now opens `/reports/general-ledger?account=`.

## The accounting

- **Cheque handed over** (payment posted): debit Trade payables (or Advances to suppliers), credit
  **2160 Cheques issued, not yet presented** (a new locked liability account, added to every
  company's chart). The bank account is not touched.
- **Bank pays the cheque** (cleared): debit 2160, credit the bank account, on that day. This is the
  line bank reconciliation matches; it shows the cheque's number.
- **Cheque stopped** before the bank paid it: the payment is cancelled (Step 26's own cancellation:
  debit 2160, credit Trade payables), so the supplier is owed again.
- **Opening bill paid**: Step 26 posts the payment as before (the opening part lands in Advances
  to suppliers), and in the same transaction a second journal moves it: debit Trade payables,
  credit Advances to suppliers. Net: the payment reduces what is owed.
- **Money back**: debit the cash or bank account; credit Advances to suppliers (for advances) and
  Trade payables (for returns' credits).

Why this is the safe treatment: what is owed to a supplier comes down on the day the supplier
holds the cheque (that is what the supplier's own books say), while the bank balance in the books
stays what the bank says until the bank pays. A cheque that is never presented never reaches the
bank. A stopped cheque puts the debt back exactly.

## Decided for Fazal, to confirm

- A cheque payment reduces what is owed to the supplier **on the day it is handed over**, not on
  the date written on the cheque. The bank moves only when the cheque clears.
- "The bank it is drawn on" is **one of the company's bank accounts** (chosen from the list), not
  typed text. A cheque cannot be drawn on a cash account.
- Statuses are **issued, cleared, cancelled (stopped)**. There is no "presented" step in between.
- A cheque is cleared **on or after the date written on it**; the date on the cheque may be any
  day (before or after it was handed over).
- **Stopping a cheque cancels its whole payment**, which keeps its number, marked cancelled. A
  replacement cheque is a new payment.
- A cheque **the bank has paid is never stopped**, and its payment is never cancelled. If such a
  payment was wrong, money back from the supplier (or a manual journal) is the way.
- Money back is taken from **particular payments and returns**, in one branch, each up to what is
  left of it, not from a single "supplier balance". This keeps every advance and every return's
  credit from being used twice (set against a bill and also given back).
- A payment that money came back from **cannot be cancelled until that money back is cancelled**.
- Opening bills belong to no branch, so only **someone who works in every branch** can pay them (as
  for customers' opening invoices). A payment from any branch can settle them.
- Opening balances that a supplier payment stands against **cannot be reversed** until those
  payments are cancelled (as for receipts).
- The opening part of a payment shows in the books as two journals on the same day (advance, then
  set against the opening bill). The supplier statement shows only the payment.

## Not done here (later)

- Home alerts for cheques that fall due belong to Batch F's Home alerts; the register shows "due
  now" / "in N days" meanwhile.
- A manual journal can still post to 2160: the list of accounts a manual journal may not touch is
  a shared function (`app.journal_source_blocked_controls`), so adding 2160 to it is a joint change.
- Printing a payment voucher with the cheque on it, and a supplier-side "cheque book" (numbers in
  sequence), were not asked for.
- Money back is not offered for a market (walk-in) supplier: nothing is ever paid ahead to one.
- An opening bill entered with more than two decimals (opening balances keep four) can be paid
  down only to the paisa; the last fraction of a paisa stays owed.
- The customer side has the race the review found here (reversing opening balances while a
  receipt is being set against them, `drizzle/0022_receipts.sql`); this migration closes it for
  suppliers only, by holding the opening entry while a payment is set against it.
- `e2e/purchase-reports.spec.ts` listed five buying reports; Batch B added three, so it failed on
  main before this batch. Its list is updated here.

## Review of the migration

One independent review of `0050_supplier_side.sql`. Fixed before the pull request: one refund
could name the same payment or return twice in two spellings of its id and take it twice (now
refused, and every refund line is checked again once written); setting a payment against opening
bills later ignored a locked month (now refused); a bank account could be archived while a cheque
drawn on it waited for the bank, leaving it impossible to clear (now refused, SE286); reversing
the opening balances could race a payment being set against them (the entry is now held); a stop
by direct cancellation wrote no stop audit row (the cancellation's trigger now writes it); two
sends of the same money-back form at the same moment (now wait for each other).
