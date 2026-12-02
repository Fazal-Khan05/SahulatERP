-- Reverses drizzle/0053_speed_check.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes. No row of any company changes: it
-- removes the two sales analysis functions and takes item profit's two settings away. The app of the
-- speed check calls both, so put the earlier app back first, or the sales reports fail.

BEGIN;
ALTER FUNCTION app.item_profit(date, date, uuid) RESET plan_cache_mode;
ALTER FUNCTION app.item_profit(date, date, uuid) RESET work_mem;
DROP FUNCTION app.sales_register_people(date, date, uuid);
DROP FUNCTION app.sales_analysis(date, date, uuid, text);
-- The row drizzle-kit wrote for 0053_speed_check (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796249724926;
COMMIT;
