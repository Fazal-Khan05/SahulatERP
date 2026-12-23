# Renames: Stock is Inventory, Needs attention is Approvals (Round 1, 2026-12-23)

Words on screen only. Addresses (`/stock`, `/inbox`), permissions, tables, error codes and code
names are as they were. No migration.

## What was built

- **Stock → Inventory** wherever it names the section or its papers: the menu, the module in
  Settings, the page and its section links, Inventory transfers, adjustments, counts and the
  count sheet, Inventory valuation, movement and ageing (screen, print and file), the heading on
  Reports, the month-end checklist, and the refusals ("Inventory is switched off for this company.").
- **Needs attention → Approvals**: the menu, the page, the bell and the link at the end of Set up.
  Home's card is **Approvals and alerts**, because it also lists customers past due and low stock.
- Unit tests, browser specs and the demo guide (docs/DEMO.md) say the new names.

## Choices for Fazal to confirm

- "Stock" stays where it means the goods: Stock on hand, Low stock, In stock, Opening stock,
  "not enough in stock", and "Annex-H1: stock statement", FBR's own name.
- The accounts keep their names in the chart of accounts (Stock in trade, Stock adjustments,
  Stock moving between branches), so a sentence that names the account still says Stock.
- An empty Approvals page still says "Nothing needs your attention."

## Left

- The line the database writes on a journal still reads "Stock adjustment in …" or "Stock count
  of …". Changing it needs a migration, and journals already posted would keep the old words.
