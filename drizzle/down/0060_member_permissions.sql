-- Reverses drizzle/0060_member_permissions.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes. Put the earlier app back first.
--
-- It forgets every choice made on the Permissions screen: each person has again everything their
-- role has. It stops, changing nothing, while anyone still has a choice or the tick, so that access
-- is never widened by accident: take the choices away on the screen first, or deactivate the person.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.active AND (m.area_limits IS NOT NULL OR m.may_invite))
     OR EXISTS (SELECT 1 FROM public.invitations i WHERE i.status = 'pending' AND i.area_limits IS NOT NULL) THEN
    RAISE EXCEPTION 'someone still has choices of their own: this would give them back everything their role has';
  END IF;
END $$;

DROP TRIGGER memberships_cancel_invitations ON public.memberships;
DROP TRIGGER memberships_clear_access ON public.memberships;
DROP FUNCTION app.cancel_invitations_made();
DROP FUNCTION app.clear_member_access();
DROP POLICY invitations_select_own ON public.invitations;
DROP FUNCTION app.invite_member(text, public.member_role, uuid[], jsonb);
DROP FUNCTION app.roles_to_give(public.member_role);
GRANT INSERT ON public.invitations TO app_runtime;
DROP FUNCTION app.set_member_access(uuid, public.member_role, jsonb, boolean);
DROP FUNCTION app.audit_reserved_invitation(text);
CREATE OR REPLACE FUNCTION app.audit_reserved_member(p_action text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
  AS $$ SELECT p_action IN ('member.change', 'member.deactivate', 'member.reactivate') $$;
DROP FUNCTION app.read_limits(public.member_role, jsonb);

-- The line at the start of each function, and the two written by hand.
DO $do$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT pg_get_functiondef(p.oid) AS text FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
    WHERE p.pronamespace = 'app'::regnamespace AND l.lanname = 'plpgsql' AND p.prosrc ~ '\n  PERFORM app\.needs\('
  LOOP
    EXECUTE regexp_replace(v.text, '\n  PERFORM app\.needs\([^\n]*\);', '', 'g');
  END LOOP;
  EXECUTE (SELECT replace(pg_get_functiondef(p.oid), $t$ AND app.may('{inventory}', 'view')$t$, '') FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname = 'branch_transfer_places');
  EXECUTE (SELECT replace(pg_get_functiondef(p.oid), $t$ OR app.may('{commissions}', 'view') IS NOT TRUE$t$, '') FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname = 'commission_statement_people');
  EXECUTE (SELECT replace(pg_get_functiondef(p.oid), $t$ 'auditor') AND app.may('{inventory}', 'view');$t$, $t$ 'auditor');$t$) FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname = 'sales_analysis');
END $do$;

DROP POLICY files_bucket_area_insert ON storage.objects;
DROP POLICY files_bucket_area_select ON storage.objects;
DO $do$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT p.polname, p.polrelid::regclass AS relation FROM pg_policy p WHERE p.polname IN ('area_select', 'area_insert', 'area_update', 'area_delete') LOOP
    EXECUTE format('DROP POLICY %I ON %s', v.polname, v.relation);
  END LOOP;
END $do$;

DROP FUNCTION app.storage_may(text, text);
DROP FUNCTION app.may_upload();
DROP FUNCTION app.file_is_loose(uuid, uuid);
DROP FUNCTION app.file_in_reach(uuid, uuid);
DROP FUNCTION app.file_upload_areas();
DROP FUNCTION app.file_areas(uuid, uuid);
DROP FUNCTION app.ledger_in_reach();
DROP FUNCTION app.audit_in_reach(text);
DROP FUNCTION app.audit_areas(text);
DROP FUNCTION app.guard_function(text, text[], text);
DROP FUNCTION app.guard_table(text, text[], text[]);
DROP FUNCTION app.check_areas(text[]);
DROP FUNCTION app.guard_rows(text, text, text);
DROP FUNCTION app.needs(text[], text);
DROP FUNCTION app.unlimited();
DROP FUNCTION app.may(text[], text);
DROP FUNCTION app.access_allows(public.member_role, jsonb, text[], text);
DROP FUNCTION app.limit_level(jsonb, text);
DROP FUNCTION app.role_area(public.member_role, text);

ALTER TABLE public.memberships DROP CONSTRAINT memberships_limits_shape;
ALTER TABLE public.memberships DROP CONSTRAINT memberships_owner_has_everything;
ALTER TABLE public.invitations DROP CONSTRAINT invitations_limits_shape;
ALTER TABLE public.invitations DROP CONSTRAINT invitations_owner_has_everything;
ALTER TABLE public.memberships DROP COLUMN may_invite;
ALTER TABLE public.memberships DROP COLUMN area_limits;
ALTER TABLE public.invitations DROP COLUMN area_limits;
-- The row drizzle-kit wrote for 0060_member_permissions (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798047184174;
COMMIT;
