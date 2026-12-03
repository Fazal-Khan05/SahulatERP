-- The speed check: what a company of 100,000 invoices showed after everything built since Step 50
-- (docs/later/speed-check.md).
-- track: joint
--
-- Hand-written, not managed by Drizzle: two new functions, and two settings given to Step 50's
-- item profit. No table, index or row changes, and nothing answers differently. Reverse with
-- drizzle/down/0054_speed_check.sql.
--
-- New, refusing for itself whoever the tables' own policies refuse:
--   app.sales_analysis(date, date, uuid, text), app.sales_register_people(date, date, uuid)
-- Given settings, its body untouched (drizzle/0043_performance.sql):
--   app.item_profit(date, date, uuid)
--
-- Why functions: read through row-level security, the planner cannot tell how many rows a policy
-- lets through, takes each table for a row or two, and loops where it should hash (as Step 50
-- found, drizzle/0043_performance.sql). The sales analysis for a month did not come back within the
-- minute the app allows, and a year took 5 to 15 seconds.
--
-- Why the settings: a function's statements are planned again for each call five times, and from
-- then on the connection may keep one plan for any dates (a "generic" plan). The company's size
-- for a month is not its size for a year: on a company of 600 invoices, item profit for a year
-- took 28 ms on a fresh connection and 3.7 seconds on one that had asked for five months before.
-- force_custom_plan plans each call for its own dates, a millisecond or two each time.
-- work_mem lets the year's 300,000 lines be added up in memory rather than on disk.

-- ── the sales analysis ──────────────────────────────────────────────────────────────────────────
-- For the sales reports by customer, item, month, salesperson and city: the lines of the posted
-- invoices and credit notes of a period, signed (a credit note takes back), with what their goods
-- cost, added up by customer, item, month or salesperson (the city's report adds up the
-- customers'). A line's cost is what its goods left stock at, on the invoice itself or on the
-- delivery note line it bills; a credit note takes back the cost of the goods that came back
-- onto the shelf, and goods written off as damaged stay a cost (the same reading as item profit).
-- A salesperson is given each line's shares: its own, or its invoice line's for a credit note,
-- or the document's one salesperson in full.
--
-- Asked through the tables' policies, a month of a company of 100,000 invoices did not come back
-- within the minute the app allows, and a year took 5 to 15 seconds. Here every line is read
-- once and added up where it is read. The same members are answered (those who read the sales
-- analysis: the owner, an accountant, an auditor and the sales manager); a member limited to
-- some branches is given those branches' documents and the shares on them; the cost only to
-- those who read what stock cost, and only of moves in warehouses they see, as the policies had it.
--
--   p_by  'customer', 'item', 'month' or 'salesperson': what the key is (a customer, an item or
--         a salesperson's id, or a month as 'YYYY-MM'). A salesperson's key is null for lines
--         with nobody on them.
CREATE FUNCTION app.sales_analysis(p_from date, p_to date, p_branch uuid, p_by text)
  RETURNS TABLE (key uuid, month text, quantity numeric, amount numeric, cost numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan SET work_mem = '32MB'
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
  v_cost boolean;
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see the sales analysis' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_by IS NULL OR p_by NOT IN ('customer', 'item', 'month', 'salesperson') THEN
    RAISE EXCEPTION 'the sales analysis is by customer, item, month or salesperson' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_cost := v_role IN ('owner', 'accountant', 'auditor');
  IF p_by <> 'salesperson' THEN
    RETURN QUERY
    WITH lines AS MATERIALIZED (
      SELECT s.kind, s.document_date, s.customer_id, s.salesperson_id AS doc_person, l.id AS line_id, l.source_line_id, l.item_id,
             (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * l.base_quantity AS quantity,
             (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * l.value * s.exchange_rate AS amount
      FROM public.sales_documents s
      JOIN public.sales_lines l ON l.tenant_id = s.tenant_id AND l.document_id = s.id
      WHERE s.tenant_id = v_tenant AND s.kind IN ('invoice', 'credit_note') AND s.status = 'submitted'
        AND s.document_date BETWEEN p_from AND p_to
        AND (p_branch IS NULL OR s.branch_id = p_branch)
        AND (v_scope IS NULL OR s.branch_id = ANY (v_scope))
    ),
    -- What the goods of each invoice line left stock at, on the invoice and on the delivery note line it bills.
    own AS (
      SELECT x.line_id, -sum(m.value) AS cost FROM lines x
      JOIN public.stock_moves m ON m.tenant_id = v_tenant AND m.source_type = 'sales_invoice' AND m.source_line_id = x.line_id
      WHERE v_cost AND x.kind = 'invoice'
        AND (v_scope IS NULL OR EXISTS (SELECT 1 FROM public.warehouses w WHERE w.tenant_id = m.tenant_id AND w.id = m.warehouse_id AND w.branch_id = ANY (v_scope)))
      GROUP BY x.line_id
    ),
    noted AS (
      SELECT x.line_id, -sum(m.value) AS cost FROM lines x
      JOIN public.stock_moves m ON m.tenant_id = v_tenant AND m.source_type = 'delivery_note' AND m.source_line_id = x.source_line_id
      WHERE v_cost AND x.kind = 'invoice'
        AND (v_scope IS NULL OR EXISTS (SELECT 1 FROM public.warehouses w WHERE w.tenant_id = m.tenant_id AND w.id = m.warehouse_id AND w.branch_id = ANY (v_scope)))
      GROUP BY x.line_id
    ),
    costed AS (
      SELECT x.*,
        CASE WHEN NOT v_cost THEN NULL
             WHEN x.kind = 'invoice' THEN coalesce(own.cost, 0) + coalesce(noted.cost, 0)
             ELSE -coalesce(cc.cost - cc.written_off, 0) END AS cost
      FROM lines x
      LEFT JOIN own ON own.line_id = x.line_id
      LEFT JOIN noted ON noted.line_id = x.line_id
      LEFT JOIN public.credit_note_line_costs cc ON v_cost AND x.kind = 'credit_note' AND cc.tenant_id = v_tenant AND cc.line_id = x.line_id
    )
    SELECT CASE p_by WHEN 'customer' THEN c.customer_id WHEN 'item' THEN c.item_id END, CASE WHEN p_by = 'month' THEN to_char(c.document_date, 'YYYY-MM') END,
      sum(c.quantity), sum(c.amount), sum(c.cost)
    FROM costed c
    GROUP BY 1, 2;
    RETURN;
  END IF;
  RETURN QUERY
    WITH lines AS MATERIALIZED (
      SELECT s.kind, s.document_date, s.customer_id, s.salesperson_id AS doc_person, l.id AS line_id, l.source_line_id, l.item_id,
             (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * l.base_quantity AS quantity,
             (CASE WHEN s.kind = 'credit_note' THEN -1 ELSE 1 END) * l.value * s.exchange_rate AS amount
      FROM public.sales_documents s
      JOIN public.sales_lines l ON l.tenant_id = s.tenant_id AND l.document_id = s.id
      WHERE s.tenant_id = v_tenant AND s.kind IN ('invoice', 'credit_note') AND s.status = 'submitted'
        AND s.document_date BETWEEN p_from AND p_to
        AND (p_branch IS NULL OR s.branch_id = p_branch)
        AND (v_scope IS NULL OR s.branch_id = ANY (v_scope))
    ),
    -- What the goods of each invoice line left stock at, on the invoice and on the delivery note line it bills.
    own AS (
      SELECT x.line_id, -sum(m.value) AS cost FROM lines x
      JOIN public.stock_moves m ON m.tenant_id = v_tenant AND m.source_type = 'sales_invoice' AND m.source_line_id = x.line_id
      WHERE v_cost AND x.kind = 'invoice'
        AND (v_scope IS NULL OR EXISTS (SELECT 1 FROM public.warehouses w WHERE w.tenant_id = m.tenant_id AND w.id = m.warehouse_id AND w.branch_id = ANY (v_scope)))
      GROUP BY x.line_id
    ),
    noted AS (
      SELECT x.line_id, -sum(m.value) AS cost FROM lines x
      JOIN public.stock_moves m ON m.tenant_id = v_tenant AND m.source_type = 'delivery_note' AND m.source_line_id = x.source_line_id
      WHERE v_cost AND x.kind = 'invoice'
        AND (v_scope IS NULL OR EXISTS (SELECT 1 FROM public.warehouses w WHERE w.tenant_id = m.tenant_id AND w.id = m.warehouse_id AND w.branch_id = ANY (v_scope)))
      GROUP BY x.line_id
    ),
    costed AS (
      SELECT x.*,
        CASE WHEN NOT v_cost THEN NULL
             WHEN x.kind = 'invoice' THEN coalesce(own.cost, 0) + coalesce(noted.cost, 0)
             ELSE -coalesce(cc.cost - cc.written_off, 0) END AS cost
      FROM lines x
      LEFT JOIN own ON own.line_id = x.line_id
      LEFT JOIN noted ON noted.line_id = x.line_id
      LEFT JOIN public.credit_note_line_costs cc ON v_cost AND x.kind = 'credit_note' AND cc.tenant_id = v_tenant AND cc.line_id = x.line_id
    ),
    -- Each line's shares: its own (on its own document, which this member sees) ...
    own_shares AS MATERIALIZED (
      SELECT o.line_id, o.user_id, o.share_percent FROM lines x
      JOIN public.sales_line_salespeople o ON o.tenant_id = v_tenant AND o.line_id = x.line_id
    ),
    bare AS MATERIALIZED (
      SELECT x.line_id, x.source_line_id, x.doc_person FROM lines x
      WHERE NOT EXISTS (SELECT 1 FROM own_shares o WHERE o.line_id = x.line_id)
    ),
    -- ... or, with none, those of the line it comes from, on a document this member sees ...
    source_shares AS MATERIALIZED (
      SELECT b.line_id, o.user_id, o.share_percent FROM bare b
      JOIN public.sales_line_salespeople o ON o.tenant_id = v_tenant AND o.line_id = b.source_line_id
      WHERE v_scope IS NULL OR EXISTS (SELECT 1 FROM public.sales_documents d WHERE d.tenant_id = o.tenant_id AND d.id = o.document_id AND d.branch_id = ANY (v_scope))
    ),
    -- ... or, with neither, the document's one salesperson in full.
    shares AS (
      SELECT o.line_id, o.user_id, o.share_percent / 100 AS share FROM own_shares o
      UNION ALL
      SELECT o.line_id, o.user_id, o.share_percent / 100 FROM source_shares o
      UNION ALL
      SELECT b.line_id, b.doc_person, 1::numeric FROM bare b WHERE NOT EXISTS (SELECT 1 FROM source_shares o WHERE o.line_id = b.line_id)
    )
    SELECT h.user_id, NULL::text, NULL::numeric, sum(c.amount * h.share), sum(c.cost * h.share)
    FROM costed c JOIN shares h ON h.line_id = c.line_id
    GROUP BY h.user_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sales_analysis(date, date, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sales_analysis(date, date, uuid, text) TO app_runtime;
--> statement-breakpoint
-- ── who sold each document of the sales register ────────────────────────────────────────────────
-- For the sales register: the salespeople of each posted invoice and credit note of a period, by
-- email, in order, as one text: those on its lines, its own salesperson, and for a credit note
-- those on the lines of the invoice it takes back from. Asked through the policies, this was
-- looked up document by document, each line share checked against its document again: 2.7
-- seconds for a year of 100,000 invoices. The same members are answered as the sales analysis
-- above; a member limited to some branches is given those branches' documents, and the shares of
-- an invoice a credit note comes from only where they see that invoice. The salespeople are the
-- company's active owners, sales managers and salespeople (app.sales_people).
CREATE FUNCTION app.sales_register_people(p_from date, p_to date, p_branch uuid DEFAULT NULL)
  RETURNS TABLE (document_id uuid, salespeople text)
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
    RAISE EXCEPTION 'not allowed to see the sales analysis' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    WITH docs AS MATERIALIZED (
      SELECT s.id, s.kind, s.source_document_id, s.salesperson_id
      FROM public.sales_documents s
      WHERE s.tenant_id = v_tenant AND s.kind IN ('invoice', 'credit_note') AND s.status = 'submitted'
        AND s.document_date BETWEEN p_from AND p_to
        AND (p_branch IS NULL OR s.branch_id = p_branch)
        AND (v_scope IS NULL OR s.branch_id = ANY (v_scope))
    ),
    who AS (
      SELECT o.document_id AS doc_id, o.user_id FROM docs d
      JOIN public.sales_line_salespeople o ON o.tenant_id = v_tenant AND o.document_id = d.id
      UNION
      SELECT d.id, d.salesperson_id FROM docs d WHERE d.salesperson_id IS NOT NULL
      UNION
      SELECT d.id, src.user_id FROM docs d
      JOIN public.sales_line_salespeople src ON src.tenant_id = v_tenant AND src.document_id = d.source_document_id
      WHERE d.kind = 'credit_note'
        AND (v_scope IS NULL OR EXISTS (SELECT 1 FROM public.sales_documents x WHERE x.tenant_id = v_tenant AND x.id = d.source_document_id AND x.branch_id = ANY (v_scope)))
    )
    SELECT w.doc_id, string_agg(DISTINCT m.email, ', ' ORDER BY m.email)
    FROM who w
    JOIN public.memberships m ON m.tenant_id = v_tenant AND m.user_id = w.user_id AND m.active AND m.role IN ('owner', 'sales_manager', 'salesperson')
    GROUP BY w.doc_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sales_register_people(date, date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sales_register_people(date, date, uuid) TO app_runtime;
--> statement-breakpoint

-- ── item profit: planned for its own dates, added up in memory ──────────────────────────────────
-- builds on 0043_performance: app.item_profit
ALTER FUNCTION app.item_profit(date, date, uuid) SET plan_cache_mode = force_custom_plan;
--> statement-breakpoint
ALTER FUNCTION app.item_profit(date, date, uuid) SET work_mem = '32MB';
