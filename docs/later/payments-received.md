# Payments received

Round 1, built 2026-12-23. Fazal asked that the payment receiving section show what was received
daily, monthly and yearly, with each customer's payments specified.

## What was built

- **Payments received** (`/receipts/received`), beside Receipts and Cheques, and on the Reports
  page under Receivables. Code: `src/modules/payments-received`.
- **Daily, Monthly, Yearly**: a row for each day, month or fiscal year with the number of
  payments, cash, bank, cleared cheques, the total, and cheques not cleared. A row opens on its
  payments, and each payment on its receipt.
- **By customer**: code, name, number of payments, total, last payment and cheques not cleared,
  the largest first. A customer opens on their payments (date, receipt, method, reference, amount).
- Filters: dates, branch, method, and part of a customer's name or code. With no dates: this month
  by day and by customer, this fiscal year by month, every year by year.
- Excel, CSV and a print page (Save as PDF from the print window), as the sales reports have.

## What counts as received

| | |
|---|---|
| Cash, and money into the bank | received, on the receipt's date |
| A cheque that has cleared | received, on the receipt's date (not the day it cleared) |
| A cheque in hand or at the bank | a column of its own, in no total |
| A bounced cheque, a cancelled receipt | never counted, on any day; a line under the table says how many there were and for how much |
| A draft | not counted |
| Money paid back to a customer | never taken off; one line under the total when there was some |

This is what commission already treats as money in (`app.commission_money_in`). The screen says it
in one line above the table; files and the printed page carry it below.

Amounts are what the customer paid, before any charge the bank kept: the figure the receipt's
journal takes off what the customer owes or adds to their advance. Receipts are recorded only in
the currency of the books, so nothing is converted, and the report says so.

## Who sees it

Whoever reads receipts today (`receipt.read`): the owner, an accountant, an auditor and the
recovery officer, each within their branches. A salesperson and the sales manager read no receipts
and still do not. Refunds are shown only to those who may read them already, and not when one
branch is chosen, since a refund belongs to no branch; choosing a method does not narrow them. For a member limited to some branches, every
copy of the report names them, so that a branch's money is not taken for the company's.

## Speed

No migration. On a copy of the speed check's company topped up to 109,793 receipts over two years,
the best of three runs for the owner: a month by day 31 ms, everything by month or year 0.14 s, by
customer (3,000 customers) 0.18 s, a year opened 0.18 s, and by customer with a name typed 0.52 s,
the slowest. `npm run perf:measure` now times these.

## Choices for Fazal to confirm

1. A cleared cheque counts on the day the customer gave it, not the day the bank cleared it. So an
   earlier day's total grows when its cheque clears.
2. "Yearly" is the company's fiscal year (2026-27), not the calendar year.
3. The newest day, month or year is at the top.
4. The customer filter is typed (part of a name or code) and covers every customer it matches.

## What is left

- A screen lists at most 500 payments or customers, a printed page 5,000 and a file 20,000 (as
  the general ledger's: an Excel file of 100,000 rows took 22 seconds to make). The totals are
  always of all of them, and the report says when it stops short.
- Counter sales are included through their receipts, all under the one walk-in customer.
