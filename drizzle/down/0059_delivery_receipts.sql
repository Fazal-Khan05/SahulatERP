-- Reverses drizzle/0059_delivery_receipts.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes. It DELETES the record of which photo is
-- the signed receipt of which delivery (the files themselves stay, as files of the company the
-- owner and the auditor see, in every branch), and nobody else can open them any more.

BEGIN;
DROP POLICY files_bucket_select_delivery_branch ON storage.objects;
DROP POLICY files_bucket_select_delivery ON storage.objects;
DROP POLICY files_bucket_insert_delivery ON storage.objects;
DROP FUNCTION app.storage_delivery_out_of_reach(text);
DROP FUNCTION app.storage_delivery_reader(text);
DROP FUNCTION app.storage_delivery_writer(text);
DROP TRIGGER files_delivery_kept ON public.files;
DROP FUNCTION app.check_delivery_file();
DROP POLICY files_select_delivery_branch ON public.files;
DROP POLICY files_update_delivery ON public.files;
DROP POLICY files_select_delivery ON public.files;
DROP POLICY files_insert_delivery ON public.files;
DROP FUNCTION app.delivery_file_out_of_reach(uuid, uuid);
DROP FUNCTION app.delivery_file_visible(uuid, uuid);
DROP FUNCTION app.audit_reserved_delivery_receipt(text);
DROP FUNCTION app.remove_delivery_receipt(uuid, uuid);
DROP FUNCTION app.attach_delivery_receipt(uuid, uuid);
DROP FUNCTION app.delivery_to_receipt(uuid);
DROP TABLE public.delivery_receipts;
DROP FUNCTION app.member_sales_people(uuid, uuid);
DROP FUNCTION app.sees_delivery(public.member_role, uuid[], uuid, uuid[], text, uuid, uuid, uuid);
-- The row drizzle-kit wrote for 0059_delivery_receipts (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798041773788;
COMMIT;
