# Customer ledger, signed delivery receipt and the full PDF

Built 2026-12-23 (round 1). Migration 0059 (one new table, `delivery_receipts`; no stored figure is
touched). Error codes SE495 to SE500.

## What was built

- **Customer ledger PDF.** The statement PDF, extended: company letterhead and colour, balance
  brought forward, date, what, number, debit, credit, running balance, closing balance, then the
  invoices unpaid today. On the customer's page: Today, This month, This year, or two dates. The
  statement screen has the same three buttons. The figures come only from `app.customer_statement`.
- **Signed delivery receipt.** A card on a posted delivery note, and on its invoice, takes a photo
  (JPG or PNG, from the camera or the files), makes it smaller in the browser (1,600 points on the
  longer side), shows it, and lets it be replaced or removed. Every change is in the activity log.
- **Download full PDF**, on a posted invoice: the invoice in the company's template, the ledger
  (this month unless the dates are changed) and the photo. Each can be left out. It works before
  any photo is uploaded.

## Choices for Fazal to confirm

1. **The photo is kept with the delivery note**, once, and its invoice shows the same one. An
   invoice made straight from an order has no delivery note, so there it is kept with the invoice.
2. **A PDF is not taken** as a signed receipt, and the screen says so. Joining an uploaded PDF to
   ours needs a new library, which is not approved.
3. **Who gets the ledger**: owner, accountant, auditor, sales manager and recovery officer, when
   they work in every branch. This is a change for a member limited to some branches: they still
   see the statement of their branches on screen, but can no longer print it, download it or share
   it by WhatsApp, because it would show a part of the balance as the whole. **Confirmed by Fazal,
   for now** (passed on by the coordinating session, 2026-12-23).
4. **Who keeps the photo**: whoever manages deliveries (owner, accountant, sales manager, a
   salesperson for their own sales, the warehouse). Their own sales include those credited to them
   before they had a login. The warehouse does not see a photo that is kept
   with an invoice, as it sees no invoices.
5. A removed or replaced photo leaves the delivery, but its file is kept: only the owner and the
   auditor can still open it, under Settings > Files.
6. "This year" is the company's own fiscal year (July when none is open yet), up to today.
7. A company on **Receipt** gets its invoice on the 80 mm roll and the ledger and photo on A4, in
   the Plain look: the ledger's columns do not fit on a roll.
8. A walk-in buyer's invoice never offers the ledger: it would list every counter sale.
9. The ledger's heading is "Customer ledger" (it was "Statement of account"), and its columns are
   Debit and Credit (they were Charged and Paid), on screen, in print and in the PDF.
10. With Collections switched off there is no ledger, as there is no statement.
11. If a photo exists but cannot be fetched, the full PDF is refused with a message, so nobody
    sends one believing the receipt is in it. A damaged photo is refused when it is uploaded.
12. Two dates typed the wrong way round change places (they gave a ledger of one day before).

## Later

- The full PDF cannot be emailed from the app yet; it is downloaded and sent by hand.
- Long ledgers take time to draw: about 1 second for 300 entries, 3 for 600, 16 for 1,500.
- The new file-store rules have been tried only against the stand-in described below. Upload one
  photo as a warehouse manager on a hosted project before relying on them.
- Files of replaced photos are never cleaned out of the object store.

## For tests

The local database has no object store. The browser spec was run with a small stand-in outside the
repo that kept files in memory and asked the local database's own `storage.objects` policies.
Supabase's real Storage was not used while building; `e2e/customer-documents.spec.ts` uses it when
it runs against a hosted project.
