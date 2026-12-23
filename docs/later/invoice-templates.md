# Invoice templates

Built 2026-12-23 (round 1). Migration 0055. Pictures of the four templates, with made-up data, are
in `docs/later/invoice-templates/`.

## What was built

- **Settings > Printing** (an owner changes it, an auditor reads it, every change is audited):
  address, phones, email, website, licence number, a second picture, bank details, terms, up to
  three signature lines, the template, the colour, and "Show previous balance on invoices". A
  sample invoice beside the form follows what is typed.
- **Four templates**, each on the print page and as a PDF: Modern (what a company gets until it
  chooses), Classic, Plain and Receipt (80 mm wide). They serve quotations, orders, delivery notes,
  invoices and credit notes.
- **The colour** is read from the logo in the browser when the logo is uploaded, and an owner can
  choose another. Text on it is black or white, whichever reads better.
- **Previous amount and total balance** on posted invoices, from the customer's ledger.
- **The letterhead** now tops every print and PDF, so statements, payslips and the rest also show
  the address and phones.

## For the session that builds the customer ledger and combined PDFs

- `getPdfLetterhead(session)` in `src/modules/letterhead/queries.ts` gives `{ letterhead, pictures }`;
  `<LetterheadPdf letterhead pictures />` in `src/modules/letterhead/pdf.tsx` goes first in a `<Page>`.
- On screen, `<PrintHeader>` reads the letterhead by itself.
- `SalesDocumentPages` in `src/modules/sales-print/pdf.tsx` gives one document's pages without the
  PDF around them; page numbers count within each document. Get its props from `getSalesPdfProps()`.
- Put typed text through `pdfText()`. Do not set `lineHeight` on a `<Page>`: the footer and its
  page numbers then vanish without an error.

## Choices for Fazal to confirm

1. The previous balance is left out for salespeople, and for members limited to some branches.
2. A customer who has paid ahead shows "700.00 CR".
3. Bank details and terms print on invoices, orders and quotations, not on delivery notes or credit
   notes. Delivery notes keep their "delivered by" and "received by" lines.
4. The salesperson prints by code and name ("E-012 Ali Raza"), with or without a login. A sale an
   accountant entered with nobody credited prints no salesperson.
5. Classic drops Percent and Net rate on a document with sales tax and no discount, to make room.
6. Statements of a company on Receipt print on A4 with the Plain letterhead.
7. "SahulatERP" moved from the top of sales documents to the small line at the foot.
8. A customer's phones and code print as they are today, not as on the invoice's date.

## What is left

- **Urdu in PDFs.** The PDF's font has Latin letters only, so Urdu words are left out and a product
  named only in Urdu shows its code. The print page shows Urdu properly. It needs an Urdu font file.
- **A WebP logo is left off PDFs**; Settings says so. The second picture takes PNG and JPEG only.
- Not tried on a real 80 mm printer.
