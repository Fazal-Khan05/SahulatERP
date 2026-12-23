-- Reverses drizzle/0055_product_summary.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes. No row of any company changes: it
-- removes the two functions the product summary reads. Put the earlier app back first, or the
-- product summary fails.

BEGIN;
DROP FUNCTION app.product_sales_totals(date, date, date, uuid);
DROP FUNCTION app.product_sales(uuid, date, date, uuid);
-- The row drizzle-kit wrote for 0055_product_summary (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798031251093;
COMMIT;
