import type { ReportSection, TrackLinks, TrackPermissions } from "./shape";

// Track A, selling and collecting: Steps 21, 22, 23, 32, 33 and 43 to 46.
//
// Whatever this track adds to a list the whole app shares, it adds here. The other two tracks
// have files of their own beside this one, and nobody edits another track's file. See
// docs/PARALLEL.md.
//
// Plain lists only. Import types, never a value from a module: the modules read this file.

/** Who may do what on this track's screens. Asked through can(), like every other permission. */
export const permissions = {
  // Step 23: email a numbered sales document to the customer. The same roles that write sales
  // documents; the database's own policy on sales_document_emails names the same four.
  "sales.email": ["owner", "accountant", "sales_manager", "salesperson"],
  // Step 32. Money received from customers, and the cheques among it. The founder's decision
  // (2026-11-14): the sales team sees what a customer owes and does not record money.
  "receipt.read": ["owner", "accountant", "auditor", "recovery_officer"],
  "receipt.manage": ["owner", "accountant", "recovery_officer"],
  // Step 21. A return and its credit note are recorded by the owner, an accountant or the sales
  // manager (the founder's decision, 2026-11-14: a salesperson asks one of them). Setting the
  // credit that is left over against other invoices is settling what a customer owes: the owner
  // and an accountant.
  "credit_note.manage": ["owner", "accountant", "sales_manager"],
  "credit_note.apply": ["owner", "accountant"],
  // Step 33. Recovery is worked by the recovery officer, the owner, the accountant and the sales
  // manager; the auditor reads it (the founder's decision, 2026-11-14). The database's policies
  // and functions in drizzle/0023_recovery.sql name the same roles.
  "recovery.read": ["owner", "accountant", "auditor", "recovery_officer", "sales_manager"],
  "recovery.manage": ["owner", "accountant", "recovery_officer", "sales_manager"],
  // Step 22. A sale at the counter to a walk-in buyer, who pays at once: it sells and takes the
  // money in one act, so it is for those who do both, the owner and an accountant. The policies
  // on counter_sales and app.walk_in_customer() in drizzle/0035_counter_sales.sql name the same two.
  "counter_sale.manage": ["owner", "accountant"],
  // Step 46. The monthly sales tax return's annexes are read by those who read the books; the
  // province the company supplies from is set by the owner or an accountant. The functions and
  // the policies in drizzle/0039_sales_tax_return.sql name the same roles.
  "tax_return.read": ["owner", "accountant", "auditor"],
  "tax_return.settings": ["owner", "accountant"],
  // Sales analysis (batch B): sales by customer, item, salesperson, city and month, and the sales
  // register. The owner and those who read the books, and the sales manager, who sees the sales of
  // the branches they work in; costs and margins only for those who already read item profit
  // (stock.cost.read). A salesperson sees their own orders, never the company's sales.
  "sales_report.read": ["owner", "accountant", "auditor", "sales_manager"],
  // Batch D. Paying a customer's credit back, and writing off a bad debt: the owner or an
  // accountant who works in every branch; the auditor reads them. The policies and functions in
  // drizzle/0050_customer_refunds_write_offs.sql name the same roles.
  "customer_refund.read": ["owner", "accountant", "auditor"],
  "customer_refund.manage": ["owner", "accountant"],
  "bad_debt.read": ["owner", "accountant", "auditor"],
  "bad_debt.manage": ["owner", "accountant"],
  // The sales team by code and name (2026-12-23): who can be credited with a sale. Only the owner
  // adds to it. The policies in drizzle/0055_sales_people.sql name the same roles.
  "sales_team.read": ["owner", "accountant", "auditor", "sales_manager"],
  "sales_team.manage": ["owner"],
} as const satisfies TrackPermissions;

/**
 * Where this track's menu entries lead: null until the screen is built, then its address. The
 * words and the order of each role's menu are in src/modules/tenant/rules.ts and do not change.
 */
export const links = {
  collections: "/recovery",
  salesReports: null,
  cheques: "/receipts/cheques",
  overdueCustomers: "/recovery/overdue",
  followUps: "/recovery/follow-ups",
  receipts: "/receipts",
  customerStatements: "/recovery/statements",
} as const satisfies TrackLinks;

/**
 * Locked accounts this track adds, by what each is for. The account itself is added in the
 * step's migration with a function app.chart_extra_<name>().
 */
export const controls = {
  // Batch D: what customers owed that will not be collected, written off.
  bad_debts: "Bad debts",
} as const satisfies Record<string, string>;

/**
 * Kinds of document this track numbers, by their two letters. The migration adds a function
 * app.document_type_<letters>() for each.
 */
export const documents = {
  // Batch D: money paid back to a customer, and a bad debt written off.
  CR: "Customer refund",
  BD: "Bad debt write-off",
} as const satisfies Record<string, string>;

/** This track's reports, listed on the Reports page under headings of its own. */
export const reports: readonly ReportSection[] = [
  {
    title: "Receivables",
    reports: [
      { label: "Aged receivables", href: "/recovery/ageing", about: "What each customer owes, by days past the due date.", permission: "recovery.read", module: "collections" },
      { label: "Balance summary", href: "/recovery/balance", about: "Who owes you money, how the total changed by day or month, and what is due when.", permission: "recovery.read", module: "collections" },
      { label: "Customer statements", href: "/recovery/statements", about: "A customer's invoices and payments over a period, with the balance after each.", permission: "recovery.read", module: "collections" },
      { label: "Payments received", href: "/receipts/received", about: "What customers paid by day, month or year, and by customer, with cheques not yet cleared on their own.", permission: "receipt.read", module: "collections" },
    ],
  },
  {
    title: "Sales analysis",
    reports: [
      { label: "Sales by customer", href: "/sales-reports/sales-by-customer", about: "What each customer bought in a period, invoices less credit notes, largest first.", permission: "sales_report.read", module: "sales" },
      { label: "Sales by item", href: "/sales-reports/sales-by-item", about: "What was sold of each item in a period, with the quantity.", permission: "sales_report.read", module: "sales" },
      { label: "Product summary", href: "/sales-reports/product-summary", about: "How much of a product is sold each day, month and year, and who bought it: at the counter or as a bulk order.", permission: "sales_report.read", module: "sales" },
      { label: "Sales by salesperson", href: "/sales-reports/sales-by-salesperson", about: "What each salesperson sold in a period; a shared line counts each person's share.", permission: "sales_report.read", module: "sales" },
      { label: "Sales by city", href: "/sales-reports/sales-by-city", about: "What was sold to the customers of each city in a period.", permission: "sales_report.read", module: "sales" },
      { label: "Sales by month", href: "/sales-reports/sales-by-month", about: "What was sold in each month of a period.", permission: "sales_report.read", module: "sales" },
      { label: "Sales register", href: "/sales-reports/sales-register", about: "Every posted invoice and credit note of a period, one line each, with totals.", permission: "sales_report.read", module: "sales" },
    ],
  },
  {
    title: "Sales tax",
    reports: [
      { label: "Sales tax return", href: "/tax-return", about: "The month's annexes for FBR (sales, payments received, purchases, imports, stock), each set beside the ledger.", permission: "tax_return.read" },
    ],
  },
];
