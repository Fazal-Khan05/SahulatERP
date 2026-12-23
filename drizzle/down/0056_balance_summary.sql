-- Reverses drizzle/0056_balance_summary.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes. No row of any company changes: it
-- removes the four functions that only the Balance summary reads. The app with that page calls
-- them, so put the earlier app back first, or the page fails.

BEGIN;
DROP FUNCTION app.invoices_dated_after(date, uuid);
DROP FUNCTION app.customer_balance_changes(date, date, text, uuid, uuid[]);
DROP FUNCTION app.receivables_open_as_at(date, uuid);
DROP FUNCTION app.customer_balances_as_at(date, uuid);
-- The row drizzle-kit wrote for 0056_balance_summary (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798035393018;
COMMIT;
