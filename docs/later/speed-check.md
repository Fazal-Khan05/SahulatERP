# Speed check

Done on 2026-12-03, before the first customer (a bike-parts importer) starts, while the founder
was asleep. It builds on Step 50's performance pass (docs/later/step-50.md) and covers what has
been built since. Nothing was timed on the shared database: everything ran on a local Postgres
(`npm run db:local`), and no volume was seeded anywhere else.

## The company it was measured on

`npm run perf:seed` (Step 50's seed, through the app's own commands), now with 2,000 items and
3,000 customers (`PERF_ITEMS`, `PERF_CUSTOMERS`; Step 50 had 300 and 500), four processes, then
the new `npm run perf:extras` for everything built since Step 50:

| | |
|---|---:|
| Posted sales invoices | 100,000 (631,655 lines) |
| Credit notes | 1,930 |
| Receipts | 68,941 |
| Purchase orders, goods received, supplier bills | 2,790 each |
| Supplier payments (400 of them by cheque, most cleared) | 2,278 |
| Journals / journal lines | 307,627 / 1,004,442 |
| Stock moves | 330,738 |
| Daily expenses (15 a day) | 2,325 |
| Money in and out, manual journals (2 a day each) | 310 each |
| Goods sent between branches (most received two days on) | 310 |
| Bad debts written off | 561 |
| Money paid back to customers | 137 |
| Payroll: 60 employees, a run approved and paid each month | 5 runs |
| Commission approved and paid (20 salespeople) | 20 payments |
| Audit rows | 1,141,559 |

The trading runs from 2026-07-01 to 2026-12-02. It cannot start earlier: a new company's tax
rates come into force on 2026-07-01, and nothing is taxed before them. So "a year of purchases,
expenses and journals" is five months here, at twice the year's pace: 100,000 invoices in five
months is denser than the first customer will be for years.

The seed left out nothing (`perf_seed.failures` empty). The extras pass left out 7 write-offs
(dated after the last day) and 163 refunds (the seed's own advance receipts went back before the
first fiscal period); it is a seed, not a product question.

## How it was timed

`npm run perf:measure` now times every list and report three times as **three members**: the
owner, an accountant, and an accountant limited to the Karachi branch (both added by
`perf:extras`). It covers what Step 50 timed and, new: Home as the page asks for it, every line
of Needs attention, the All lists, the six sales analysis reports, the cash and bank lists
(daily expenses, money in and out, transfers, expenses, tax to pay over), branch transfers,
customer refunds and bad debts, supplier refunds, payroll runs and loans. "The month" is the
thirty days up to the last day; "the year" is everything. The bar is 3 seconds, and 1.5 for
Home. The "before" column is main as it stood (1.12.0) on the same database; the "after" is this
branch.

`PERF_JSON` writes every timing as JSON. `scripts/perf/explain.run.ts` runs `EXPLAIN ANALYZE` of
any statement as one of the three members (`PERF_ACTION=explain PERF_SQL=file PERF_OUT=file
PERF_AS=owner|accountant|branch`), through the identity proof, so a plan is the plan the app gets.

## What was slow, and what changed

Nothing below changes what any screen answers. Each changed question is set beside the question
as it was, on the same data, in `src/db/performance.test.ts`, for every kind of member who reads
it, whole and by branch.

### 1. The sales analysis (sales by customer, item, salesperson, city, month): did not come back

**Before**: for a month, every one of the five grouped reports ran into the minute the app
allows a statement and failed, for the owner, the accountant and the branch accountant alike.
For a year they took 5.2 to 15.4 seconds. Read through the tables' policies, the planner took the
period's 300,000 sales lines for a few thousand, and found each line's cost (what its goods left
stock at) by looking among the stock moves one line at a time; a month of lines was few enough
for it to choose to loop, and the loops never finished. Salespeople's shares were looked up the
same way. On a small company of 600 invoices the same reports for a year already took over a
minute.

**After**: `app.sales_analysis(from, to, branch, by)` reads the period's lines once, matches them
with the stock moves that took their goods out and the shares of whoever sold them, and adds them
up by customer, item, month or salesperson where it reads them. (The city's report takes the
customers' totals and adds them up by city.) It answers the members the policies answered: the
owner, an accountant, an auditor and the sales manager; a branch-limited member those branches'
documents and the shares on them; the cost only to those who may see what stock cost, and only
of moves in warehouses they see. EXPLAIN ANALYZE of a year, as the owner: hash joins throughout,
1.5 seconds for customer, item and month, 2.3 for salesperson.

| | Before | After |
|---|---:|---:|
| A month, any grouping | over 60 s (failed) | 0.7 to 1.1 s |
| A year, by customer / item / month | 5.2 to 5.6 s | 1.8 s |
| A year, by city | 5.8 s | 2.2 s |
| A year, by salesperson | 15.4 s | 2.6 s |

### 2. The sales register: who sold each document, looked up document by document

**Before**: 2.6 seconds for a year. Each of 101,930 documents asked for its salespeople, and each
of the 300,091 line shares found was checked against its document again by the policy.

**After**: `app.sales_register_people(from, to, branch)` names the salespeople of every document
of the period at once: 0.5 seconds, 1.4 for the whole report.

### 3. Item profit, and any report a connection has asked for before: plans kept for the wrong dates

A database function plans its statements afresh for its first five calls on a connection; from
then on it may keep one plan for whatever dates it is given. The app's connections are pooled, so
in real use nearly every call is past the fifth. Measured with the explain runner on a small
company of 600 invoices (the first customer's size, not the seed's): item profit for the year
took **28 ms** on a fresh connection and **3.7 seconds** on one that had asked for five months
before. On the large company it went from 1.8 to 2.1 seconds, and the sales analysis from 2.1 to
4.1, the same way.

`app.item_profit` and both new functions now plan each call for its own dates
(`plan_cache_mode = force_custom_plan`, a millisecond or two a call) and add up in memory rather
than on disk (`work_mem = '32MB'`, for that function only). Item profit for a year: 2.0 to 1.4
seconds. The other functions that read a period were tried the same way (ledger totals,
commission statements, the customer statement, the tax return's annexes): none kept a worse
plan, so none was changed.

### 4. The expenses lists: every expense set beside every account

**Before**: on the small seed, the expenses list (the newest 200) took 0.4 to 0.6 seconds and
daily expenses for the year 0.5 to 0.7: through the policies the planner took the 4,650 expenses
for 70 and the accounts for one, and set each expense beside each of 73 accounts (334,800 rows
compared) before it sorted and kept 200.

**After**: the newest expenses are chosen first and only then given their accounts, lines and
suppliers. The join to accounts dropped none before (an expense's account is a foreign key, and
whoever reads expenses reads every account), so it is not asked again. On the small company: 12
ms, and 130 ms for a year of daily expenses. On the large one the planner had guessed better and
the lists were already fast (33 ms and 55 ms); they are now 3 ms and 17 ms. A small company is
what the first customer is, which is why it was changed.

## What is still nearest the bar, and why

Everything is under the bar on this Mac, Home included (0.5 s against 1.5). The hosted database
is slower than this Mac (Step 50 found the same), so what is over about 1.5 seconds here could
come near 3 seconds there:

- **Sales by salesperson and by city for a year** (2.6 s, 2.2 s): every line of the year is read,
  with its cost and its shares. The books' Sales figure set beside the total is read separately
  through the policies (0.4 s of it). The fix, when a company is this busy: keep a total for each
  customer, item and salesperson by month, written as invoices post.
- **Stock ageing** (1.6 s), **valuation** (1.1 s), **low stock** (1.0 s), **movement** (0.8 s):
  each reads every stock move ever made, as Step 50 said. A kept balance for each item and
  warehouse at each month's end would end that. Not changed: under the bar, and the fix is a new
  table, not a query.
- **Item profit for a year** (1.4 s), **commission statements** (1.3 s), **cash flow for a year**
  (1.2 s), **commission earned** (1.1 s): each grows with the year.
- **Orders to deliver** (0.9 s): reads every order ever submitted to find the open ones
  (Step 50's note: mark an order closed when its last line is invoiced).

None of these was changed, because none was over the bar.

## Not done, on purpose

- No index was added: none of the slow questions was slow for want of one.
- Nothing a member sees changed, so the version stays 1.12.
- The migration is `0053_speed_check` on this branch. Batch G's 0053 merges first; this one
  becomes **0054** when this branch takes main in (`npm run db:set-aside` and `db:put-back`, as
  the batches did). It writes no function another track wrote except Step 50's `app.item_profit`
  (joint, and given two settings only; its body is untouched).

## Every list and report, before and after

Company of 100,000 posted invoices (above). Each figure is the best of three runs on the founder's Mac; "—" is a screen that member does not see. "Over 60 s" is the app's own limit on a statement: the screen failed.

| Where | What | Owner before | after | Accountant before | after | One branch before | after | Target |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Every page | the company, its name and switches | 4 ms | 4 ms | 3 ms | 2 ms | 3 ms | 2 ms | 3 s |
| Home | the whole page | 527 ms | 508 ms | 510 ms | 511 ms | 342 ms | 351 ms | 1.5 s |
| Home | the owner's figures, month to date | 315 ms | 322 ms | 421 ms | 428 ms | 400 ms | 404 ms | 1.5 s |
| Home | needs attention, every line | 495 ms | 502 ms | 497 ms | 495 ms | 342 ms | 345 ms | 1.5 s |
| Home | needs attention: orders on hold | 137 ms | 132 ms | 132 ms | 131 ms | 135 ms | 131 ms | 1.5 s |
| Home | needs attention: cheques | 22 ms | 22 ms | 21 ms | 21 ms | 15 ms | 15 ms | 1.5 s |
| All lists | sales | 24 ms | 26 ms | 21 ms | 21 ms | 20 ms | 18 ms | 3 s |
| All lists | sales, searching a customer's name | 341 ms | 330 ms | 323 ms | 327 ms | 214 ms | 223 ms | 3 s |
| All lists | purchases | 35 ms | 34 ms | 35 ms | 35 ms | 31 ms | 31 ms | 3 s |
| All lists | purchases, searching | 35 ms | 34 ms | 35 ms | 35 ms | 31 ms | 31 ms | 3 s |
| Sales | list: quotation | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Sales | list: order | 5 ms | 5 ms | 4 ms | 4 ms | 4 ms | 4 ms | 3 s |
| Sales | list: delivery | 18 ms | 18 ms | 18 ms | 18 ms | 16 ms | 17 ms | 3 s |
| Sales | list: invoice | 6 ms | 6 ms | 6 ms | 6 ms | 5 ms | 6 ms | 3 s |
| Sales | list: credit_note | 10 ms | 12 ms | 11 ms | 12 ms | 9 ms | 9 ms | 3 s |
| Sales | list: invoices, searching a customer's name | 314 ms | 313 ms | 320 ms | 313 ms | 205 ms | 199 ms | 3 s |
| Sales | list: invoices, searching a number | 7 ms | 6 ms | 7 ms | 6 ms | 6 ms | 5 ms | 3 s |
| Sales | list: invoices, searching what nobody has | 302 ms | 297 ms | 302 ms | 298 ms | 196 ms | 195 ms | 3 s |
| Sales | orders to deliver | 933 ms | 937 ms | 953 ms | 948 ms | 885 ms | 884 ms | 3 s |
| Sales | one invoice | 11 ms | 11 ms | 9 ms | 10 ms | 2 ms | 2 ms | 3 s |
| Sales | picker: customers | 6 ms | 5 ms | 6 ms | 6 ms | 6 ms | 6 ms | 3 s |
| Sales | picker: items | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Sales | a customer's credit | 2 ms | 2 ms | 2 ms | 2 ms | 1 ms | 1 ms | 3 s |
| Customers | list | 8 ms | 8 ms | 8 ms | 8 ms | 8 ms | 8 ms | 3 s |
| Customers | list, searching | 9 ms | 9 ms | 9 ms | 9 ms | 9 ms | 9 ms | 3 s |
| Suppliers | list | 3 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Items | list | 4 ms | 4 ms | 4 ms | 4 ms | 4 ms | 4 ms | 3 s |
| Items | list, searching | 3 ms | 3 ms | 3 ms | 3 ms | 3 ms | 3 ms | 3 s |
| Price lists | list | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 3 s |
| Sales reports | sales-by-customer, the month | over 60 s | 696 ms | over 60 s | 689 ms | over 60 s | 446 ms | 3 s |
| Sales reports | sales-by-customer, the year | 5.49 s | 1.82 s | 5.52 s | 1.80 s | 2.95 s | 1.41 s | 3 s |
| Sales reports | sales-by-item, the month | over 60 s | 674 ms | over 60 s | 675 ms | over 60 s | 437 ms | 3 s |
| Sales reports | sales-by-item, the year | 5.56 s | 1.82 s | 5.57 s | 1.69 s | 2.94 s | 1.39 s | 3 s |
| Sales reports | sales-by-salesperson, the month | over 60 s | 940 ms | over 60 s | 867 ms | over 60 s | 549 ms | 3 s |
| Sales reports | sales-by-salesperson, the year | 15.40 s | 2.60 s | 15.31 s | 2.59 s | 7.78 s | 1.71 s | 3 s |
| Sales reports | sales-by-city, the month | over 60 s | 1.08 s | over 60 s | 1.07 s | over 60 s | 810 ms | 3 s |
| Sales reports | sales-by-city, the year | 5.79 s | 2.19 s | 5.78 s | 2.21 s | 3.28 s | 1.79 s | 3 s |
| Sales reports | sales-by-month, the month | over 60 s | 663 ms | over 60 s | 664 ms | over 60 s | 414 ms | 3 s |
| Sales reports | sales-by-month, the year | 5.24 s | 1.83 s | 5.32 s | 1.84 s | 2.78 s | 1.39 s | 3 s |
| Sales reports | sales-register, the month | 783 ms | 527 ms | 768 ms | 532 ms | 475 ms | 367 ms | 3 s |
| Sales reports | sales-register, the year | 2.63 s | 1.40 s | 2.62 s | 1.42 s | 1.46 s | 808 ms | 3 s |
| Receipts | list | 64 ms | 65 ms | 66 ms | 61 ms | 44 ms | 41 ms | 3 s |
| Receipts | cheques, all | 39 ms | 44 ms | 40 ms | 42 ms | 19 ms | 19 ms | 3 s |
| Receipts | picker: customers | 7 ms | 6 ms | 6 ms | 6 ms | 6 ms | 6 ms | 3 s |
| Receipts | refunds to customers | 3 ms | 3 ms | 3 ms | 2 ms | — | — | 3 s |
| Receipts | bad debts written off | 3 ms | 3 ms | 3 ms | 3 ms | — | — | 3 s |
| Recovery | aged receivables | 553 ms | 560 ms | 547 ms | 544 ms | 314 ms | 320 ms | 3 s |
| Recovery | follow-up marks | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Recovery | follow-ups due | 1 ms | 2 ms | 1 ms | 1 ms | 1 ms | 2 ms | 3 s |
| Recovery | promises | 2 ms | 2 ms | 2 ms | 2 ms | 1 ms | 2 ms | 3 s |
| Recovery | one customer | 4 ms | 4 ms | 4 ms | 4 ms | 3 ms | 3 ms | 3 s |
| Recovery | customer statement, the month | 6 ms | 5 ms | 5 ms | 5 ms | 4 ms | 4 ms | 3 s |
| Recovery | customer statement, the year | 5 ms | 4 ms | 4 ms | 4 ms | 4 ms | 4 ms | 3 s |
| Cash and bank | daily expenses, the month | 16 ms | 13 ms | 16 ms | 13 ms | 13 ms | 8 ms | 3 s |
| Cash and bank | daily expenses, the year | 55 ms | 17 ms | 57 ms | 17 ms | 46 ms | 14 ms | 3 s |
| Cash and bank | money in | 3 ms | 3 ms | 3 ms | 3 ms | 1 ms | 1 ms | 3 s |
| Cash and bank | money out | 3 ms | 3 ms | 3 ms | 3 ms | 1 ms | 1 ms | 3 s |
| Cash and bank | transfers | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 3 s |
| Cash and bank | expenses | 33 ms | 3 ms | 34 ms | 3 ms | 32 ms | 3 ms | 3 s |
| Cash and bank | tax to pay over | 3 ms | 3 ms | 3 ms | 2 ms | 0 ms | 0 ms | 3 s |
| Stock | on hand | 23 ms | 23 ms | 22 ms | 22 ms | 15 ms | 16 ms | 3 s |
| Stock | transfers | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Stock | branch transfers | 3 ms | 3 ms | 3 ms | 3 ms | 3 ms | 3 ms | 3 s |
| Stock | adjustments | 7 ms | 7 ms | 7 ms | 7 ms | 5 ms | 5 ms | 3 s |
| Stock | counts | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Stock | item choices | 5 ms | 5 ms | 4 ms | 4 ms | 4 ms | 4 ms | 3 s |
| Stock reports | choices | 3 ms | 3 ms | 3 ms | 3 ms | 3 ms | 3 ms | 3 s |
| Stock reports | valuation, the month | 1.11 s | 1.11 s | 1.12 s | 1.12 s | 744 ms | 745 ms | 3 s |
| Stock reports | valuation, the year | 1.11 s | 1.11 s | 1.11 s | 1.12 s | 743 ms | 739 ms | 3 s |
| Stock reports | movement, the month | 816 ms | 810 ms | 804 ms | 795 ms | 489 ms | 494 ms | 3 s |
| Stock reports | movement, the year | 828 ms | 829 ms | 826 ms | 817 ms | 513 ms | 507 ms | 3 s |
| Stock reports | ageing, the month | 1.64 s | 1.65 s | 1.63 s | 1.63 s | 966 ms | 962 ms | 3 s |
| Stock reports | ageing, the year | 1.61 s | 1.62 s | 1.63 s | 1.62 s | 960 ms | 948 ms | 3 s |
| Stock reports | low-stock, the month | 965 ms | 966 ms | 985 ms | 982 ms | 936 ms | 921 ms | 3 s |
| Stock reports | low-stock, the year | 999 ms | 991 ms | 998 ms | 999 ms | 930 ms | 937 ms | 3 s |
| Stock reports | item-profit, the month | 797 ms | 756 ms | 791 ms | 751 ms | 609 ms | 621 ms | 3 s |
| Stock reports | item-profit, the year | 2.02 s | 1.36 s | 2.02 s | 1.35 s | 1.36 s | 1.01 s | 3 s |
| Stock reports | movement of one item, the year | 15 ms | 17 ms | 14 ms | 14 ms | 11 ms | 11 ms | 3 s |
| Reports | trial balance, the month | 449 ms | 447 ms | 446 ms | 447 ms | 407 ms | 400 ms | 3 s |
| Reports | profit and loss, the month | 395 ms | 395 ms | 397 ms | 394 ms | 389 ms | 384 ms | 3 s |
| Reports | balance sheet, the month | 447 ms | 446 ms | 445 ms | 449 ms | 407 ms | 410 ms | 3 s |
| Reports | cash flow, the month | 474 ms | 471 ms | 454 ms | 448 ms | 42 ms | 43 ms | 3 s |
| Reports | general ledger of trade receivables, the month | 706 ms | 701 ms | 715 ms | 713 ms | 359 ms | 361 ms | 3 s |
| Reports | trial balance, the year | 445 ms | 446 ms | 441 ms | 447 ms | 406 ms | 402 ms | 3 s |
| Reports | profit and loss, the year | 450 ms | 446 ms | 458 ms | 444 ms | 441 ms | 413 ms | 3 s |
| Reports | balance sheet, the year | 461 ms | 454 ms | 458 ms | 449 ms | 411 ms | 413 ms | 3 s |
| Reports | cash flow, the year | 1.17 s | 1.16 s | 1.16 s | 1.17 s | 70 ms | 69 ms | 3 s |
| Reports | general ledger of trade receivables, the year | 444 ms | 448 ms | 450 ms | 449 ms | 207 ms | 213 ms | 3 s |
| Reports | general ledger of trade receivables, the year, as a file | 797 ms | 793 ms | 804 ms | 796 ms | 413 ms | 414 ms | 3 s |
| Reports | accounts to choose from | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Journals | list | 4 ms | 4 ms | 4 ms | 4 ms | 2 ms | 2 ms | 3 s |
| Purchases | orders | 8 ms | 8 ms | 8 ms | 8 ms | 6 ms | 6 ms | 3 s |
| Purchases | orders to receive | 76 ms | 77 ms | 76 ms | 76 ms | 76 ms | 76 ms | 3 s |
| Purchases | goods received | 32 ms | 32 ms | 34 ms | 32 ms | 29 ms | 29 ms | 3 s |
| Purchases | order choices | 7 ms | 7 ms | 6 ms | 7 ms | 6 ms | 7 ms | 3 s |
| Purchases | bills | 5 ms | 5 ms | 6 ms | 5 ms | 4 ms | 4 ms | 3 s |
| Purchases | payments | 9 ms | 10 ms | 10 ms | 10 ms | 8 ms | 8 ms | 3 s |
| Purchases | returns | 2 ms | 2 ms | 1 ms | 2 ms | 1 ms | 2 ms | 3 s |
| Purchases | refunds from suppliers | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 3 s |
| Purchases | shipments | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Purchases | withholding to pay | 14 ms | 14 ms | 13 ms | 13 ms | 10 ms | 10 ms | 3 s |
| Purchases | goods received not billed | 208 ms | 211 ms | 203 ms | 209 ms | 148 ms | 148 ms | 3 s |
| Buying reports | choices | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 1 ms | 3 s |
| Buying reports | aged-payables, the month | 56 ms | 57 ms | 56 ms | 57 ms | 36 ms | 35 ms | 3 s |
| Buying reports | aged-payables, the year | 56 ms | 55 ms | 58 ms | 57 ms | 36 ms | 37 ms | 3 s |
| Buying reports | withholding-register, the month | 22 ms | 22 ms | 22 ms | 22 ms | 8 ms | 7 ms | 3 s |
| Buying reports | withholding-register, the year | 33 ms | 33 ms | 31 ms | 31 ms | 13 ms | 14 ms | 3 s |
| Buying reports | section-165, the month | 8 ms | 8 ms | 8 ms | 8 ms | 7 ms | 7 ms | 3 s |
| Buying reports | section-165, the year | 20 ms | 20 ms | 20 ms | 20 ms | 14 ms | 14 ms | 3 s |
| Buying reports | grni, the month | 206 ms | 203 ms | 207 ms | 208 ms | 148 ms | 147 ms | 3 s |
| Buying reports | grni, the year | 206 ms | 206 ms | 208 ms | 204 ms | 150 ms | 150 ms | 3 s |
| Buying reports | supplier statement, the year | 4 ms | 5 ms | 4 ms | 4 ms | 4 ms | 4 ms | 3 s |
| Commission | plans | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Commission | earned, everyone | 1.11 s | 1.11 s | 1.12 s | 1.11 s | 862 ms | 888 ms | 3 s |
| Commission | earned, one person | 638 ms | 637 ms | 627 ms | 638 ms | 506 ms | 502 ms | 3 s |
| Commission | payments | 3 ms | 3 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Commission | statements, the month | 1.22 s | 1.23 s | 1.36 s | 1.37 s | 64 ms | 65 ms | 3 s |
| Commission | statements, the year | 1.34 s | 1.33 s | 1.34 s | 1.35 s | 65 ms | 66 ms | 3 s |
| Commission | one statement, the year | 878 ms | 874 ms | 870 ms | 861 ms | 34 ms | 47 ms | 3 s |
| Payroll | employees | 5 ms | 5 ms | 4 ms | 4 ms | 3 ms | 3 ms | 3 s |
| Payroll | runs | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 2 ms | 3 s |
| Payroll | loans | 1 ms | 2 ms | 1 ms | 2 ms | 1 ms | 2 ms | 3 s |
| Settings | activity | 672 ms | 672 ms | — | — | — | — | 3 s |
| Settings | sign-ins | 155 ms | 157 ms | — | — | — | — | 3 s |
