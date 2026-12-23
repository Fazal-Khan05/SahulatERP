-- Reverses drizzle/0057_invoice_templates.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes: every company's printed details, second
-- picture, template and colour are lost. Its name, logo, tax numbers and documents stay. The app of
-- the invoice templates reads the table, so put the earlier app back first, or printing fails.

BEGIN;
DROP FUNCTION app.salesperson_names(uuid[]);
DROP TABLE public.print_settings;
-- The row drizzle-kit wrote for 0057_invoice_templates (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798036139419;
COMMIT;
