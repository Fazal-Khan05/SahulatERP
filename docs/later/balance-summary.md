# Balance summary: what was built, and what is left

What Fazal asked for: "a balance summary that shows total daily and monthly amount of money we have
to get from people from the market with their name". Collections and Reports now have a page
**Balance summary** (`/recovery/balance`) in three parts.

1. **Who owes you.** As at any day up to today: the total at the top, then every customer, the
   largest first, with code, phone, city, salesperson, balance, the overdue part and the last
   payment. A name opens the customer's statement. Customers who paid ahead are listed and totalled
   apart ("In credit"), and never taken off the total quietly.
2. **How it changed.** Day by day or month by month: owed at the start, new sales, received, returns
   and corrections, owed at the end. Each row adds up and ends where the next one starts. Under the
   table, what the returns and corrections were.
3. **What is due.** Day by day or month by month by due date, with what is already late first. A date
   opens the invoices behind it, under their customers.

Each part prints and downloads to Excel and CSV as it is shown. City, salesperson and branch can be
picked; the page, the file and the printed page then say what the totals are for.

## Where the figures come from

- A balance is read from the books, as the customer's statement reads it: Trade receivables (1200)
  less Advances from customers (2130). What is due is read from the invoices, as Aged receivables
  reads it. The parts meet: unpaid invoices less money paid ahead is what customers owe.
- For those who read the books, with no filter on, each part ends with the figure in the books on
  that day and the difference, which should always be 0.00.
- Migration `0055_balance_summary.sql` adds four functions that only read: no table, index or row
  changes. They ask who is reading for themselves, and are open to those who read Aged receivables.

## Choices for Fazal to confirm

- **A cheque counts as received on the day it is taken**, and is owed again from the day it bounces.
  This is how the books and the statement already work.
- **Overdue part.** Money a customer paid ahead counts against their oldest invoices first, so the
  overdue part is never more than what they owe. "What is due" and Overdue customers show the
  invoices as they stand, so their overdue total can be higher; the page says by how much.
- **An invoice due today is not overdue** until tomorrow.
- **The salesperson** is the one on the customer's latest invoice, if that person is in the sales
  team today. A sale an accountant entered with nobody named counts as "No salesperson".
- **The recovery officer does not see salespeople here**, since their role does not show the sales
  team anywhere else.
- **With a branch picked** (or for a member kept to some branches), the figures are that branch's
  own invoices, less what was paid or credited against them wherever it was entered. The opening
  balances and money paid ahead belong to the whole company and are left out; the page says so.
- **An invoice dated ahead** is counted from its own date. Aged receivables counts it at once, so
  the page says how many there are and for how much.
- **Day by day goes back one year at most**, month by month ten years.

## Left for later

- The salesperson's name comes from `selectSalesPeople()`. When it gives an employee's code and name
  in place of the login email, `balancesOf`, `offered.people` and the filter's own words in
  `balance-queries.ts` are the three places to use it.
- `e2e/recovery.spec.ts` can fail at "Post invoice" on a fast machine: it types the order's date
  before the page is ready, the date goes back to today, and an invoice dated before its order is
  refused. Filling the date after the customer and the item, as `e2e/balance-summary.spec.ts` does,
  cures it.

## How it was proven

- `src/modules/recovery/balance.test.ts` works a made-up November by hand (credit sales, a part
  payment, an advance, a bounced cheque, a credit note, a refund, a write-off), then holds all three
  parts against the ledger on every day from 1 November to 15 December, for the company and for each
  branch.
- An independent review of the accounting found faults in the branch figures, in past days after
  opening balances were reversed, and in reading the books a moment after the figures. All are put
  right, with a test for each.
- With 100,000 invoices each part took 1.2 to 2.5 seconds on a busy machine, where Aged receivables
  took 1.0.
