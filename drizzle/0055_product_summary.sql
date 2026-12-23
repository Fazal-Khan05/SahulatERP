-- The product summary: how much of one product was sold, to whom, at the counter or as a bulk
-- order, and what every product sold today, this month and this year (docs/later/product-summary.md).
-- track: joint
--
-- Hand-written, not managed by Drizzle: two new functions. No table, index or row changes.
-- Reverse with drizzle/down/0055_product_summary.sql.
--
-- Both read what app.sales_analysis reads (drizzle/0054_speed_check.sql), in the same way: the
-- lines of posted invoices and credit notes, before sales tax, in the item's own unit and in the
-- company's own currency. Both answer the members it answers (the owner, an accountant, an auditor
-- and the sales manager), and give a member limited to some branches those branches' documents.
-- What goods cost is not read. A counter sale is an invoice named by public.counter_sales.
--
-- Why functions: read through row-level security, one product's 400 lines took 0.2 seconds, each
-- checked against its document one at a time, and every product's year took over 4 seconds, on
-- the speed check's company of 100,000 invoices.

-- One product's documents of a period, one row each, however many of its lines name the product:
-- an invoice as it was, a credit note with minus. For a credit note, `counter` says whether the
-- invoice it takes back from was a counter sale.
CREATE FUNCTION app.product_sales(p_item uuid, p_from date, p_to date, p_branch uuid)
  RETURNS TABLE (document_id uuid, kind text, number text, document_date date, customer_id uuid, buyer_name text, counter boolean, quantity numeric, amount numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan SET work_mem = '32MB'
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see the product summary' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    WITH docs AS (
      SELECT s.id, sum(l.base_quantity) AS quantity, sum(l.value) AS value
      FROM public.sales_lines l
      JOIN public.sales_documents s ON s.tenant_id = l.tenant_id AND s.id = l.document_id
      WHERE l.tenant_id = v_tenant AND l.item_id = p_item
        AND s.kind IN ('invoice', 'credit_note') AND s.status = 'submitted'
        AND s.document_date BETWEEN p_from AND p_to
        AND (p_branch IS NULL OR s.branch_id = p_branch)
        AND (v_scope IS NULL OR s.branch_id = ANY (v_scope))
      GROUP BY s.id
    )
    SELECT s.id, s.kind, s.number, s.document_date, s.customer_id, s.buyer_name, c.id IS NOT NULL,
      (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * d.quantity,
      (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * d.value * s.exchange_rate
    FROM docs d
    JOIN public.sales_documents s ON s.tenant_id = v_tenant AND s.id = d.id
    LEFT JOIN public.counter_sales c ON c.tenant_id = v_tenant
      AND c.invoice_id = CASE WHEN s.kind = 'credit_note' THEN s.source_document_id ELSE s.id END;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_sales(uuid, date, date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_sales(uuid, date, date, uuid) TO app_runtime;
--> statement-breakpoint
-- What each product sold, less what came back, on a day, from the start of its month and from the
-- start of its year, up to that day. The year is read once. Products with nothing in the year are
-- left out.
CREATE FUNCTION app.product_sales_totals(p_today date, p_month date, p_year date, p_branch uuid)
  RETURNS TABLE (item_id uuid, today numeric, month numeric, year numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan SET work_mem = '32MB'
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see the product summary' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    WITH lines AS (
      SELECT l.item_id, s.document_date, (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * l.base_quantity AS quantity
      FROM public.sales_documents s
      JOIN public.sales_lines l ON l.tenant_id = s.tenant_id AND l.document_id = s.id
      WHERE s.tenant_id = v_tenant AND s.kind IN ('invoice', 'credit_note') AND s.status = 'submitted'
        AND s.document_date BETWEEN least(p_month, p_year) AND p_today
        AND (p_branch IS NULL OR s.branch_id = p_branch)
        AND (v_scope IS NULL OR s.branch_id = ANY (v_scope))
    )
    SELECT x.item_id,
      coalesce(sum(x.quantity) FILTER (WHERE x.document_date = p_today), 0),
      coalesce(sum(x.quantity) FILTER (WHERE x.document_date >= p_month), 0),
      coalesce(sum(x.quantity) FILTER (WHERE x.document_date >= p_year), 0)
    FROM lines x
    GROUP BY x.item_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_sales_totals(date, date, date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_sales_totals(date, date, date, uuid) TO app_runtime;
