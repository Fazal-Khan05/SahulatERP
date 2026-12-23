# Product summary

Round 1, 2026-12-23. The founder's words: "how many pens are sold daily, how many monthly, how many
yearly", and "to whom we sold a pen, and whether it was a counter sale or a bulk order".

## What was built

- **Reports, Sales analysis, Product summary** (`/sales-reports/product-summary`), after Sales by
  item, and a link on each item's own page. Read by those who read the sales reports
  (`sales_report.read`), within their branches. No cost or profit on it.
- **With no product picked:** every product with what was sold of it today, this month and this
  year, sortable by each column, each opening its summary. A box finds one by code or name.
- **One product:** Daily, Monthly or Yearly, a period, a branch. How much was sold (sold, of which
  counter sale and bulk order, returned, net, net sales) with a bar chart of the net quantity; and
  who bought it, sale by sale with a link to each invoice, or added up by customer.
- Print (both parts on the letterhead) and Excel and CSV for each part. In a file the quantities
  are numbers, so they can be added up.
- **Migration 0055** (`-- track: joint`, additive, with its down file): two functions that only
  read, `app.product_sales` and `app.product_sales_totals`. They read what `app.sales_analysis`
  reads and answer the same members.
- `ReportTableView` (`src/app/(app)/reports/_parts/report-table.tsx`) can now make one column
  links, and no longer breaks a date or a document's number over two lines, in every report.

The tests set the totals beside Sales by item for five kinds of reader, four periods, each branch
and each way of cutting the period, with counter sales, bulk invoices, a carton of 24, a discount,
and a return of each kind (`src/modules/product-summary/product-summary.test.ts`).

## Speed

Timed on a copy of the speed check's company (100,000 invoices), as it is and with one product put
on 30,000 of the invoices and 25,000 counter sales. The Mac was busy with other sessions: Sales by
item for a year, 1.8 s in docs/later/speed-check.md, took 3.7 to 10 s in these runs. The slowest of three members:

| | As it is | One very popular product |
|---|---:|---:|
| Every product | 0.3 s | 0.4 s |
| One product, a month, each sale | 0.6 s | 0.5 s |
| One product, a year, each sale | 1.9 s | 1.7 s |
| One product, a year, by customer | under 0.1 s | 2.3 s |
| One product, a year, every sale, as a file | 1.7 s | 3.5 s |

Most of "each sale" is naming who sold it (`app.sales_register_people`, which reads every document
between the first and last sale shown). `npm run perf:measure` now times these too
(`PERF_ONLY="product summary"`). Why functions: through the tables' policies, every product's year
took over 4 seconds.

## Choices for Fazal to confirm

1. **A year is the fiscal year** (July to June), as in the other reports, not January to December.
2. **Usual periods:** Daily shows the last 30 days, Monthly the last 12 months, Yearly the last 5
   fiscal years. Changing between them goes back to that one's usual dates.
3. **A return is a row of its own**, minus, on the day of the credit note, and is marked "Return
   (counter sale)" or "Return (bulk order)". So the totals are the ones Sales by item shows.
4. **Days with nothing sold** are left out of the table; the chart shows the gap.
5. **By customer, walk-in buyers are told apart by the name typed at the counter**, shown as "Bilal
   Ahmed (walk-in)". Two people of one name are counted together. The counter always asks for a
   name today, so "Walk-in customer" only shows if that is ever made optional.
6. **The rate** is for one of the item's own unit, after discount and before sales tax, even when a
   carton was sold. A product on two lines of one invoice is one sale, with the average rate.
7. **The salesperson** is whoever sold the invoice, as the sales register names them. On an invoice
   whose lines belong to different people, all of them are named.
8. The screen lists 200 products and the newest 300 sales (or largest 300 customers); the totals
   are for all of them, and the files and the printed page have every row.

## Left

- The sales manager's menu shows Reports greyed out (`salesReports: null` in
  `src/tracks/selling.ts`, from before this work), though they may read the sales reports. They
  reach the product summary from an item's page or by its address.
