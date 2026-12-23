-- Reverses drizzle/0055_sales_people.sql. Never run automatically. Run it by hand, as postgres,
-- only after showing it to the founder and getting a yes. Put the earlier app back first.
--
-- It removes the sales team's codes and names (the employee list keeps its own). It stops, changing
-- nothing, if anyone without a login has been given a sale, a plan, a place in the hierarchy or
-- commission: the earlier version has nowhere to keep that.

BEGIN;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.sales_people p
    WHERE NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.tenant_id = p.tenant_id AND m.user_id = p.id)
      AND (app.sales_person_used(p.tenant_id, p.id) OR EXISTS (SELECT 1 FROM public.sales_documents d WHERE d.tenant_id = p.tenant_id AND d.salesperson_id = p.id))
  ) THEN
    RAISE EXCEPTION 'someone without a login has sales, a plan or commission: this cannot be reversed';
  END IF;
END $$;

DO $do$
DECLARE
  v_change record;
  v_policy record;
  v_text text;
BEGIN
  FOR v_change IN SELECT * FROM (VALUES
    (1, 'sales_register_people', 1, $t$    SELECT w.doc_id, string_agg(DISTINCT p.code || ' ' || p.name, ', ' ORDER BY p.code || ' ' || p.name)
    FROM who w
    JOIN public.sales_people s ON s.tenant_id = v_tenant AND s.id = w.user_id
    JOIN public.sales_people p ON p.tenant_id = v_tenant AND p.id = coalesce(s.same_as, s.id)
    -- A sale with nobody on it is filed under whoever wrote it: an accountant is not its salesperson for that.
    WHERE w.shared OR NOT EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.tenant_id = v_tenant AND m.user_id = s.id AND m.role NOT IN ('owner', 'sales_manager', 'salesperson'))
$t$, $t$    SELECT w.doc_id, string_agg(DISTINCT m.email, ', ' ORDER BY m.email)
    FROM who w
    JOIN public.memberships m ON m.tenant_id = v_tenant AND m.user_id = w.user_id AND m.active AND m.role IN ('owner', 'sales_manager', 'salesperson')
$t$),
    (2, 'sales_register_people', 1, $t$SELECT d.id, src.user_id, true FROM docs d$t$, $t$SELECT d.id, src.user_id FROM docs d$t$),
    (3, 'sales_register_people', 1, $t$SELECT d.id, d.salesperson_id, false FROM docs d$t$, $t$SELECT d.id, d.salesperson_id FROM docs d$t$),
    (4, 'sales_register_people', 1, $t$SELECT o.document_id AS doc_id, o.user_id, true AS shared FROM docs d$t$, $t$SELECT o.document_id AS doc_id, o.user_id FROM docs d$t$),
    (5, 'commission_statement', 1, $t$NOT EXISTS (SELECT 1 FROM public.sales_people sp WHERE sp.tenant_id = v_tenant AND sp.id = p_user)$t$, $t$NOT EXISTS (SELECT 1 FROM public.memberships ms WHERE ms.tenant_id = v_tenant AND ms.user_id = p_user)$t$),
    (6, 'pay_commission', 1, $t$  PERFORM 1 FROM public.memberships m WHERE m.tenant_id = v_tenant AND m.user_id = p_user FOR NO KEY UPDATE;
  SELECT p.code || ' ' || p.name INTO v_name FROM public.sales_people p WHERE p.tenant_id = v_tenant AND p.id = p_user FOR NO KEY UPDATE;
$t$, $t$  SELECT m.email INTO v_name FROM public.memberships m WHERE m.tenant_id = v_tenant AND m.user_id = p_user FOR NO KEY UPDATE;
$t$),
    (7, 'commission_after_document', 1, $t$    ORDER BY m.user_id
    FOR NO KEY UPDATE;
  -- And each seller themself: one who does not sign in has no membership to hold.
  PERFORM 1 FROM public.sales_people p
    WHERE p.tenant_id = NEW.tenant_id AND p.id IN (
      SELECT s.user_id FROM public.sales_line_salespeople s WHERE s.tenant_id = NEW.tenant_id AND s.document_id = NEW.id)
    ORDER BY p.id
    FOR NO KEY UPDATE;
$t$, $t$    ORDER BY m.user_id
    FOR NO KEY UPDATE;
$t$),
    (8, 'commission_team', 1, $t$SELECT mine.id, 0 FROM unnest(app.my_sales_people()) AS mine (id)
$t$, $t$SELECT app.current_user_id(), 0
$t$),
    (9, 'credit_note_settled', 1, $t$d.salesperson_id = ANY (app.my_sales_people())$t$, $t$d.salesperson_id = v_user$t$),
    (10, 'credit_note_settled', 1, $t$n.salesperson_id = ANY (app.my_sales_people())$t$, $t$n.salesperson_id IS NOT DISTINCT FROM v_user$t$),
    (11, 'open_order_quantities', 1, $t$o.salesperson_id = ANY ((SELECT app.my_sales_people())::uuid[])$t$, $t$o.salesperson_id IS NOT DISTINCT FROM v_user$t$),
    (12, 'orders_to_deliver', 1, $t$o.salesperson_id = ANY ((SELECT app.my_sales_people())::uuid[])$t$, $t$o.salesperson_id IS NOT DISTINCT FROM v_user$t$),
    (13, 'order_progress', 1, $t$o.salesperson_id = ANY ((SELECT app.my_sales_people())::uuid[])$t$, $t$o.salesperson_id IS NOT DISTINCT FROM v_user$t$),
    (14, 'post_sales_invoice', 1, $t$NOT coalesce(v_doc.salesperson_id = ANY (app.my_sales_people()), false)$t$, $t$v_doc.salesperson_id IS DISTINCT FROM v_user$t$),
    (15, 'cancel_delivery', 1, $t$NOT coalesce(v_doc.salesperson_id = ANY (app.my_sales_people()), false)$t$, $t$v_doc.salesperson_id IS DISTINCT FROM v_user$t$),
    (16, 'post_delivery', 1, $t$NOT coalesce(v_doc.salesperson_id = ANY (app.my_sales_people()), false)$t$, $t$v_doc.salesperson_id IS DISTINCT FROM v_user$t$),
    (17, 'writes_sales_document', 1, $t$ STABLE
$t$, $t$ IMMUTABLE
$t$),
    (18, 'writes_sales_document', 1, $t$p_salesperson IS NOT DISTINCT FROM p_user OR p_salesperson = ANY (app.my_sales_people())$t$, $t$p_salesperson IS NOT DISTINCT FROM p_user$t$),
    (19, 'check_sales_document_part', 1, $t$NOT app.sales_person_offered(NEW.tenant_id, NEW.user_id)$t$, $t$NOT EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id AND m.active AND m.role IN ('owner', 'sales_manager', 'salesperson')
    )$t$),
    (20, 'check_sales_document', 1, $t$NOT app.sales_person_offered(s.tenant_id, s.user_id)$t$, $t$NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.tenant_id = s.tenant_id AND m.user_id = s.user_id AND m.active AND m.role IN ('owner', 'sales_manager', 'salesperson'))$t$),
    (21, 'check_sales_document', 2, $t$o.salesperson_id = ANY (app.my_sales_people())$t$, $t$o.salesperson_id IS NOT DISTINCT FROM v_me$t$)
  ) AS c (n, name, times, was, becomes) ORDER BY c.n LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v_text FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname = v_change.name;
    IF (length(v_text) - length(replace(v_text, v_change.was, ''))) / length(v_change.was) <> v_change.times THEN
      RAISE EXCEPTION 'app.% does not read as this migration expects (change %)', v_change.name, v_change.n;
    END IF;
    EXECUTE replace(v_text, v_change.was, v_change.becomes);
  END LOOP;
  FOR v_policy IN
    SELECT p.polname, pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS checked
    FROM pg_policy p WHERE p.polrelid = 'public.sales_documents'::regclass AND p.polname IN ('sales_documents_select', 'sales_documents_update', 'sales_documents_delete')
  LOOP
    IF position('salesperson_id = ANY (( SELECT app.my_sales_people() AS my_sales_people)::uuid[])' IN v_policy.qual) = 0 OR (v_policy.checked IS NOT NULL AND position('salesperson_id = ANY (( SELECT app.my_sales_people() AS my_sales_people)::uuid[])' IN v_policy.checked) = 0) THEN
      RAISE EXCEPTION 'policy % does not read as this migration expects', v_policy.polname;
    END IF;
    EXECUTE format('ALTER POLICY %I ON public.sales_documents USING (%s)', v_policy.polname, replace(v_policy.qual, 'salesperson_id = ANY (( SELECT app.my_sales_people() AS my_sales_people)::uuid[])', 'salesperson_id = ( SELECT app.current_user_id() AS current_user_id)'))
      || CASE WHEN v_policy.checked IS NULL THEN '' ELSE format(' WITH CHECK (%s)', replace(v_policy.checked, 'salesperson_id = ANY (( SELECT app.my_sales_people() AS my_sales_people)::uuid[])', 'salesperson_id = ( SELECT app.current_user_id() AS current_user_id)')) END;
  END LOOP;
END $do$;

ALTER TABLE public.commission_accruals DROP CONSTRAINT commission_accruals_user_fk;
ALTER TABLE public.commission_accruals ADD CONSTRAINT commission_accruals_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.commission_accruals DROP CONSTRAINT commission_accruals_seller_fk;
ALTER TABLE public.commission_accruals ADD CONSTRAINT commission_accruals_seller_fk FOREIGN KEY (tenant_id, seller_user_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.commission_payments DROP CONSTRAINT commission_payments_user_fk;
ALTER TABLE public.commission_payments ADD CONSTRAINT commission_payments_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.commission_plans DROP CONSTRAINT commission_plans_user_fk;
ALTER TABLE public.commission_plans ADD CONSTRAINT commission_plans_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.sales_hierarchy DROP CONSTRAINT sales_hierarchy_user_fk;
ALTER TABLE public.sales_hierarchy ADD CONSTRAINT sales_hierarchy_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.sales_hierarchy DROP CONSTRAINT sales_hierarchy_manager_fk;
ALTER TABLE public.sales_hierarchy ADD CONSTRAINT sales_hierarchy_manager_fk FOREIGN KEY (tenant_id, manager_user_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.sales_documents DROP CONSTRAINT sales_documents_salesperson_fk;
ALTER TABLE public.sales_documents ADD CONSTRAINT sales_documents_salesperson_fk FOREIGN KEY (tenant_id, salesperson_id) REFERENCES public.memberships (tenant_id, user_id);
ALTER TABLE public.sales_line_salespeople DROP CONSTRAINT sales_line_salespeople_member_fk;
ALTER TABLE public.sales_line_salespeople ADD CONSTRAINT sales_line_salespeople_member_fk FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships (tenant_id, user_id);

DROP TRIGGER employees_sales_person ON public.employees;
DROP TRIGGER memberships_sales_person ON public.memberships;
DROP POLICY sales_people_select ON public.sales_people;
DROP TABLE public.sales_people;
DROP FUNCTION app.sync_employee_sales_person();
DROP FUNCTION app.sales_person_used(uuid, uuid);
DROP FUNCTION app.add_member_sales_person();
DROP FUNCTION app.check_sales_person();
DROP FUNCTION app.next_sales_person_code();
DROP FUNCTION app.sales_team();
DROP FUNCTION app.sales_person_offered(uuid, uuid);
DROP FUNCTION app.my_sales_people();
DROP FUNCTION app.sales_person_name(text);
DROP FUNCTION app.new_sales_person_code(uuid);
-- The row drizzle-kit wrote for 0055_sales_people (its "when" in drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798031589116;
COMMIT;
