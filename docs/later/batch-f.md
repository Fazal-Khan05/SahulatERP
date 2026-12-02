# Batch F: Home's "Needs attention" and sharing by WhatsApp (2026-12-02; not a numbered step of the plan)

Version 1.9. No migration; nothing new is stored.

## What it does

- **Home → Needs attention** was a fixed "Nothing needs your attention." with a link to the inbox,
  so it was always empty. It is now a list read from the books each time, each line with a count
  and a link (`src/modules/alerts`, shown by `src/app/(app)/_home/needs-attention.tsx`):
  items at or below their reorder level (`/stock`); customers past due, with the amount
  (`/recovery/overdue`); customer cheques due to deposit today or overdue (`/receipts/cheques`);
  promises to pay due today or broken (`/recovery/follow-ups`); supplier bills due within 7 days
  or overdue, with what is owed (`/purchases/bills`); orders waiting for approval (`/sales?kind=order`);
  drafts over 7 days old: invoices, supplier bills, stock counts. Lines with nothing are left out.
  - Each line is one read-only query; they all go in one transaction on one connection. With 400
    items, 400 invoices, 150 customers, 150 promises and 300 bills the whole card is read in
    well under a second on a local database (`alerts.test.ts` fails above 2 seconds).
  - A line appears only for a role that can already read that thing and only while its module is
    on (`alertKeysFor`): the payroll administrator sees nothing; the warehouse manager sees stock
    and counts; a salesperson sees the orders and drafts they wrote (the database's own rule);
    the recovery officer sees overdue, cheques and promises. A member limited to a branch sees
    what the database shows them: stock in their warehouses, their branches' invoices and bills.
  - The inbox (`/inbox`, the "Open the list" link) is unchanged and still holds the things to
    approve or post (an order over its limit, cheques in hand, counts to post).
- **Share by WhatsApp**: a button that opens `https://wa.me/<number>?text=...` with a short English
  message (`src/modules/whatsapp-share`). On a posted invoice (Print and send card), on a customer
  statement, and as "Remind by WhatsApp" on an overdue customer's recovery page. The phone is the
  customer's primary contact's (any contact's with a phone if there is no primary). The message
  says who it is from, the number, the amount, the due date and a polite line, and that the PDF
  follows. No file and no public link is sent: the person presses send in WhatsApp themselves.
  With no usable phone the button says "(no phone saved)" and WhatsApp opens without a number.
  For whoever can already read the document (the button is on the page they can open).

## Decided for Fazal, to confirm

- **Numbers.** 0300-1234567, +92 300 1234567 and 3001234567 all become 92 300 1234567. A number
  with a leading 0 or ten digits is taken as Pakistani; one written with +, or of 11 to 15 digits
  with no leading 0, is taken as already international. Anything else (too short, letters) is
  treated as "no phone".
- **Promises.** "Broken" counts only promises broken in the last 30 days; an older broken promise
  would otherwise sit on Home forever. A member limited to some branches sees only promises of
  customers who still owe something in their branches (promises are not kept by branch).
- **Supplier bills with no due date** are left out (nothing says when they fall due).
- **Stock at or below the reorder level** is counted per item across the warehouses the member
  sees, not per warehouse. An item with a reorder level and no stock at all counts; an archived
  item or one with no level does not. A branch-limited member can see an item as low that the
  owner, with all warehouses, does not.
- **Orders waiting for approval** is shown to every role that reads sales, not only the owner
  who approves (a salesperson sees their own held orders).
- **Cheques "to deposit"** is shown to every role that reads receipts, including the auditor.
- **"Drafts older than 7 days"** counts from when the draft was created.
- **Dates in the WhatsApp message** are written "9 Sep 2026", not 09-09-2026, so no reader can
  mistake day for month. The greeting is "Dear <name>"; amounts are in the company's base
  currency for statements and reminders, the invoice's own currency for an invoice.
- **The invoice's Print and send card** now also has the WhatsApp button; the Email form stays
  as it was.

## Left for later

- A reminder button on each row of the overdue list (it needs every customer's phone in one read).
- Sending the PDF itself, or a link to it (WhatsApp Business API or a public link: Fazal's decision).
- The demo guide (docs/DEMO.md) still describes Needs attention as three lines; Home now also lists
  whatever else the demo books hold (an overdue customer, low stock, old drafts).
