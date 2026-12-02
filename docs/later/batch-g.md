# Batch G: period close and fixed assets

Migration `0053_period_close_fixed_assets` (joint). Two things:

1. **Period close** (the accountant's menu, Period close; for the owner, a link from Settings,
   Fiscal periods). A month-end checklist read from the books, each line with a link: drafts dated
   in the month (sales, receipts, purchases, stock, journals), stock counts not posted, the month's
   payroll not approved, bank accounts not reconciled to the month's end, goods received not
   billed, and whether the trial balance balances. Then **Lock the month** (the lock the owner
   already had). Below it, each fiscal year: how many months are locked, and **Close the year**.
2. **Fixed assets** (owner and accountant menus, Fixed assets): categories, the register, monthly
   depreciation, disposal, and the Fixed asset register report (also on the Reports page).

## The accounting

**Year-end close** (YC-2526-00001), one journal dated the year's last day, belonging to no branch:
each income account debited with its balance for the year, each expense account credited with
its, and Retained earnings credited with the profit (debited with a loss). Allowed only once every
month of the year is locked, the year has ended, and every earlier year's income and expenses are
closed (years are closed in order).

**How the reports read across a closed year** (read first: `src/modules/reports/rules.ts` already
shows profit not yet closed as "Profit of earlier years, not yet moved to retained earnings"). A
report of profit (profit and loss, the retained earnings statement, the owner's figures) leaves out
every closing journal inside its period; a report of balances (balance sheet, trial balance)
leaves out only one dated on its last day; one dated before the period always counts. So:

- Profit and loss for the closed year still shows its income and expenses (not nil).
- Balance sheet on the year's last day: the year's profit shows as "Profit for this fiscal year";
  from the next day it stands in Retained earnings, and the "earlier years" line disappears.
- Trial balance over the closed year: income and expenses as they were (before closing). A trial
  balance running past the year's end shows the balances after the close, as the ledger does.
- Statement of retained earnings: the closing journal is not counted as a direct posting.
- The owner's figures on Home: unchanged by the close.
- The general ledger shows the closing journal as it is, on the day it is dated.

**Monthly depreciation** (DP-2627-00001), one journal dated the month's last day for every asset:
debit the category's depreciation expense, credit its accumulated depreciation account (lines
added up by account). Straight line: each month an asset is brought up to (cost − residual) ×
months in use ÷ life, to the paisa, never past cost less residual. Months in use count from the
month it was bought or came into the books, whichever is later. An asset whose purchase journal
is reversed afterwards is no longer depreciated and cannot be disposed of; take it off the
register.

**Disposal** (AD-2627-00001): debit accumulated depreciation (its depreciation to date), debit the
cash or bank account (what it was sold for), credit the cost account (its cost), and the
difference to a new locked account **4210 Gain or loss on disposal of fixed assets** (an income
account: a gain is a credit, a loss a debit), given to every company's chart. Depreciation due up
to the month before and not yet charged (a month not run, or an asset put on the register late)
is charged in the same journal (debit the depreciation expense), so no month is ever skipped.

**Register report** as at a day: every asset in the books by then and not yet gone, by category,
with cost, depreciation to that day and book value; below, what the ledger holds on the
categories' cost and accumulated depreciation accounts, and a **difference** line (ledger less
register). A difference means cost or depreciation in the ledger the register does not hold: a
purchase not yet on the register, or a journal by hand on those accounts.

## Decided for Fazal, to confirm

- **Who:** the checklist is read by the owner, an accountant and the auditor; only the owner locks
  a month (as before). A year is closed by the owner or an accountant; a close is undone only by
  the owner, with a reason. Fixed assets are kept by the owner and an accountant, read by the
  auditor. All of it only by someone who works in every branch.
- **Locking with things waiting:** the month can still be locked while the checklist shows
  something waiting; the screen says so. The checklist informs, it does not block.
- **A closed year cannot have a month unlocked** until the owner undoes the close. Undoing posts
  a reversal on the same last day; the year can then be closed again with a new number.
- **Years are closed in order**, oldest first, and undone newest first. A year that has not ended
  cannot be closed, even with every month locked.
- **One closing journal for the whole company**, not one per branch. A branch's own balance
  sheet in a later year still shows that branch's past profit as "earlier years".
- **"Reconciled to the month's end"** means: a bank statement brought in that reaches the
  month's last day, and every entry and statement line up to that day matched. A cheque not yet
  presented therefore shows the account as waiting.
- **Payroll** counts as waiting only when someone was employed in the month and its run is not
  approved or paid.
- **Goods received not billed** counts notes dated by the month's end that are not billed now (not
  as they stood at the month's end).
- **Registering posts nothing.** An asset is put on the register against a purchase already in
  the books on a category's cost account (a supplier bill's line, money out, the opening
  balances, or a journal by hand), up to what that purchase put there. There is no form that
  buys an asset and registers it in one step.
- **Depreciation already charged** can be given only for an asset from the opening balances or a
  journal by hand, and only up to what that journal put on the accumulated depreciation account.
- **Straight line only.** Reducing balance was left out: with catch-up and late registration it
  is not simple, and the safe default is one method.
- **A full month in the month bought, none in the month it goes.** What is due before that month and
  not yet charged is charged with the disposal, not refused.
- **Depreciation is run for a month once it has ended and before it is locked**, in order: a
  month before one already run cannot be run (its share is caught up in the later one).
- **Only the latest month's run can be cancelled** (by reversal, while its month is open), and not
  if an asset it charged has since gone.
- **An asset put on the register by mistake** can be taken off only before any depreciation;
  after that it is sold or written off.
- **The usual categories** (one button): Furniture and fixtures, Office equipment and computers,
  Vehicles on 1510, 1520, 1530, all sharing 1590 Accumulated depreciation and 5320 Depreciation.
- **Money from a sale** goes into a cash or bank account; a sale on credit to a customer is not
  offered.
- **Disposals are not undone** in this batch; a mistake is corrected with a journal by hand.

## For the tax adviser

- No tax depreciation: the Income Tax Ordinance's rates (Third Schedule: initial allowance, tax
  depreciation by class, reducing balance) are not applied. The books use straight line over the
  life the company chooses; the tax computation's figures would have to be worked out separately.
- The gain or loss on disposal is the accounting figure; the tax gain (against tax written-down
  value) is not worked out.

## Not done here (later)

- A manual journal can still post to the categories' accounts (cost, accumulated depreciation) and
  to 4210; the register report's difference line shows the effect. Blocking them is the shared
  list `app.journal_source_blocked_controls` (a joint change).
- Fixed assets on the supplier bill form itself (tick a line as an asset), asset tags or numbers,
  revaluation, impairment, transfers between branches, partial disposals.
- A Home alert for a month that has ended without its depreciation run.
- The period-close checklist does not look at commissions, shipments or the sales-tax return, nor
  at "depreciation not run for the month" or "register differs from the ledger" (worth adding).
- A branch's own reports never see the closing journal (it belongs to no branch), so a branch's
  balance sheet in a later year shows that branch's past profit as "earlier years".
- An account with a balance can be archived; the close, a depreciation run and a disposal then
  refuse, naming the account to restore (SE432).

## Review of the migration

One independent review of `0053_period_close_fixed_assets.sql`. Fixed before the pull request: a
disposal could skip depreciation never charged on an asset registered late (now charged in the
disposal's own journal); an asset whose purchase journal was reversed afterwards kept being
depreciated and could be disposed of (now skipped and refused); an archived income, expense or
category account made the close, a run or a disposal fail with an unclear message (now named,
SE432); a trial balance running past a closed year's end left the close out and disagreed with
the ledger (now only a close on its last day is left out); the 4210 account could clash with an
existing account of the same name; the usual categories now wait for the lock before checking;
bank entries before a bank's first statement no longer keep it on the checklist for ever.
Left as they are: the trial-balance check on the checklist reads every line to the month's end
(it can only fail if something is badly wrong, which is the point); sending the register form again
with the same key compares the main figures only.
