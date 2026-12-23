-- The balance summary: who owes the company money on a day, how that total moved, and what falls
-- due when (docs/later/balance-summary.md).
-- track: joint
--
-- Hand-written, not managed by Drizzle: four new functions that only read. No table, index or
-- row changes, and no function that exists is touched. Reverse with
-- drizzle/down/0056_balance_summary.sql.
--
-- New, each refusing for itself whoever app.receivables_open_all() refuses:
--   app.customer_balances_as_at(date, uuid)
--   app.receivables_open_as_at(date, uuid)
--   app.customer_balance_changes(date, date, text, uuid, uuid[])
--   app.invoices_dated_after(date, uuid)
--
-- Why functions: the recovery officer and the sales manager read what customers owe and do not
-- read journals, so (like app.customer_statement, drizzle/0024_recovery.sql) these run with the
-- table owner's rights and first ask who is reading. And read through the tables' policies, a
-- large company's lines are planned as a handful and looped over (drizzle/0043_performance.sql).
--
-- What a customer owes the company is read as their statement reads it: every line that names them
-- in Trade receivables or in Advances from customers.
--
-- What a customer owes one BRANCH (p_branch, or a reader limited to some branches) is not read from
-- that branch's lines. A receipt's journal is in the branch the receipt was entered in, or in none,
-- and not in its invoice's: a customer who had paid would stand there as owing. It is read from the
-- branch's own invoices less what was set against them, wherever that was entered, as
-- app.receivables_open_all() reads it. What belongs to the whole company (the opening balances,
-- and money paid ahead) is in no branch, as everywhere else.

-- ── what each customer owed at the end of a day ─────────────────────────────────────────────────
-- One row for every customer with a line in either account by that day (for a branch: with an
-- invoice of its by that day), those who owe nothing included:
--   receivable       debits less credits in Trade receivables
--   advances         credits less debits in Advances from customers: money the company holds of
--                    theirs, not yet set against an invoice (none for a branch). They owe
--                    receivable less advances.
--   paid_on, paid    the last receipt that stood at the end of that day (a cheque counts from the
--                    day it was received, until the day it bounced)
--   salesperson_id   who made the latest sale to them: a customer has no salesperson of their
--                    own, so it is the one on their latest invoice that names one
-- The last receipt and the salesperson are facts about the customer, and stay what they are in every
-- branch the reader sees, whichever of them p_branch names.
CREATE FUNCTION app.customer_balances_as_at(p_on date, p_branch uuid DEFAULT NULL)
  RETURNS TABLE (customer_id uuid, receivable numeric, advances numeric, paid_on date, paid numeric, salesperson_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan SET work_mem = '32MB'
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
  v_whole boolean := p_branch IS NULL AND v_scope IS NULL;
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'recovery_officer', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see what customers owe' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'a day is needed' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
    WITH held AS (
      SELECT l.customer_id,
        coalesce(sum(l.debit - l.credit) FILTER (WHERE a.control_type = 'ar'), 0) AS receivable,
        coalesce(sum(l.credit - l.debit) FILTER (WHERE a.control_type = 'customer_advances'), 0) AS advances
      FROM public.journal_lines l
      JOIN public.journals j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
      JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.tenant_id = v_tenant AND l.customer_id IS NOT NULL AND a.control_type IN ('ar', 'customer_advances')
        AND j.journal_date <= p_on AND v_whole
      GROUP BY l.customer_id
      UNION ALL
      SELECT b.customer_id, coalesce(sum(o.total - o.settled), 0), 0
      FROM (
        SELECT DISTINCT d.customer_id FROM public.sales_documents d
        WHERE d.tenant_id = v_tenant AND d.kind = 'invoice' AND d.status = 'submitted' AND d.document_date <= p_on
          AND (p_branch IS NULL OR d.branch_id = p_branch)
          AND (v_scope IS NULL OR d.branch_id = ANY (v_scope))) b
      LEFT JOIN app.receivables_open_as_at(p_on, p_branch) o ON o.customer_id = b.customer_id
      WHERE NOT v_whole
      GROUP BY b.customer_id
    ),
    last_paid AS (
      SELECT DISTINCT ON (r.customer_id) r.customer_id, r.receipt_date, r.amount
      FROM public.receipts r
      WHERE r.tenant_id = v_tenant AND r.status <> 'draft' AND r.receipt_date <= p_on
        AND (v_scope IS NULL OR r.branch_id = ANY (v_scope))
        -- One that has bounced or been cancelled since still stood until the day it was taken back.
        AND (r.status = 'posted' OR NOT EXISTS (
          SELECT 1 FROM public.journals x
          WHERE x.tenant_id = r.tenant_id AND x.reverses_journal_id = r.journal_id AND x.journal_date <= p_on))
      ORDER BY r.customer_id, r.receipt_date DESC, r.posted_at DESC, r.id
    ),
    last_sold AS (
      SELECT DISTINCT ON (d.customer_id) d.customer_id, d.salesperson_id
      FROM public.sales_documents d
      WHERE d.tenant_id = v_tenant AND d.kind = 'invoice' AND d.status = 'submitted' AND d.salesperson_id IS NOT NULL
        AND d.document_date <= p_on
        AND (v_scope IS NULL OR d.branch_id = ANY (v_scope))
      ORDER BY d.customer_id, d.document_date DESC, d.submitted_at DESC, d.id
    )
    SELECT h.customer_id, h.receivable, h.advances, p.receipt_date, p.amount, s.salesperson_id
    FROM held h
    LEFT JOIN last_paid p ON p.customer_id = h.customer_id
    LEFT JOIN last_sold s ON s.customer_id = h.customer_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.customer_balances_as_at(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.customer_balances_as_at(date, uuid) TO app_runtime;
--> statement-breakpoint

-- ── the invoices that were not settled at the end of a day ──────────────────────────────────────
-- app.receivables_open_all() (drizzle/0050_customer_refunds_write_offs.sql) as things stood at the
-- end of a day: the invoices dated by then and the opening balances in the books by then, less
-- what had been set against each by then.
--   A receipt settles from the day it is set against the invoice until the day its journal is
--   reversed (the day a cheque bounced, or a receipt was cancelled).
--   A credit note settles from the day it is set against the invoice; it is never taken back.
--   A write-off settles from its own day until the day it is undone.
-- Each of those posts its journal to Trade receivables on the same day, so on any day these add up
-- to that account.
--
-- An invoice can stand as settled for MORE than it came to on a day that is past: a receipt
-- cancelled today, and another dated before today entered in its place, both stood in between. Its
-- row is given as it is, so the rows still add up to the account.
CREATE FUNCTION app.receivables_open_as_at(p_on date, p_branch uuid DEFAULT NULL)
  RETURNS TABLE (customer_id uuid, kind text, id uuid, number text, document_date date, due_date date, total numeric, settled numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan SET work_mem = '32MB'
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'recovery_officer', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see what a customer has to pay' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'a day is needed' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
    WITH taken_back AS (
      SELECT r.id AS receipt_id, x.journal_date AS on_day
      FROM public.receipts r
      JOIN public.journals x ON x.tenant_id = r.tenant_id AND x.reverses_journal_id = r.journal_id
      WHERE r.tenant_id = v_tenant AND r.status IN ('bounced', 'cancelled')
    ),
    paid AS (
      SELECT a.invoice_id, a.opening_balance_id, sum(a.amount) AS amount
      FROM public.receipt_allocations a
      LEFT JOIN taken_back t ON t.receipt_id = a.receipt_id
      WHERE a.tenant_id = v_tenant AND a.posted_at IS NOT NULL AND a.allocated_on <= p_on
        AND (a.voided_at IS NULL OR t.on_day > p_on)
      GROUP BY a.invoice_id, a.opening_balance_id
    ),
    credited AS (
      SELECT c.invoice_id, c.opening_balance_id, sum(c.amount) AS amount
      FROM public.credit_note_allocations c
      WHERE c.tenant_id = v_tenant AND c.allocated_on <= p_on
      GROUP BY c.invoice_id, c.opening_balance_id
    ),
    written_off AS (
      SELECT w.invoice_id, w.opening_balance_id, sum(w.amount) AS amount
      FROM public.bad_debt_write_off_lines w
      JOIN public.bad_debt_write_offs o ON o.tenant_id = w.tenant_id AND o.id = w.write_off_id
      WHERE w.tenant_id = v_tenant AND o.write_off_date <= p_on AND (o.status = 'posted' OR o.cancel_date > p_on)
      GROUP BY w.invoice_id, w.opening_balance_id
    ),
    items AS (
      SELECT d.customer_id, 'invoice'::text AS kind, d.id, d.number, d.document_date, coalesce(d.due_date, d.document_date) AS due_date, d.branch_id, d.total,
        coalesce(p.amount, 0) + coalesce(c.amount, 0) + coalesce(w.amount, 0) AS settled
      FROM public.sales_documents d
      LEFT JOIN paid p ON p.invoice_id = d.id
      LEFT JOIN credited c ON c.invoice_id = d.id
      LEFT JOIN written_off w ON w.invoice_id = d.id
      WHERE d.tenant_id = v_tenant AND d.kind = 'invoice' AND d.status = 'submitted' AND d.document_date <= p_on
      UNION ALL
      -- In the books from the day they were opened, whatever the invoice's own date. Opening balances
      -- that were reversed are reversed on that same day, so they never stood; but a receipt or a
      -- write-off set against one, and taken back before the reversal, did stand in the days
      -- between, so what was settled on it then is given against an amount of nothing.
      SELECT b.customer_id, 'opening'::text, b.id, b.document_number, b.document_date, coalesce(b.due_date, b.document_date), NULL::uuid, CASE WHEN e.status = 'posted' THEN b.debit ELSE 0 END,
        coalesce(p.amount, 0) + coalesce(c.amount, 0) + coalesce(w.amount, 0)
      FROM public.opening_balances b
      JOIN public.opening_entries e ON e.tenant_id = b.tenant_id AND e.id = b.opening_entry_id
      LEFT JOIN paid p ON p.opening_balance_id = b.id
      LEFT JOIN credited c ON c.opening_balance_id = b.id
      LEFT JOIN written_off w ON w.opening_balance_id = b.id
      WHERE b.tenant_id = v_tenant AND b.customer_id IS NOT NULL AND b.kind = 'receivable' AND e.status IN ('posted', 'reversed') AND e.opening_date <= p_on
    )
    SELECT i.customer_id, i.kind, i.id, i.number, i.document_date, i.due_date, i.total, i.settled
    FROM items i
    WHERE i.total <> i.settled
      AND (p_branch IS NULL OR i.branch_id = p_branch)
      AND (v_scope IS NULL OR i.branch_id = ANY (v_scope));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.receivables_open_as_at(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.receivables_open_as_at(date, uuid) TO app_runtime;
--> statement-breakpoint

-- ── how what customers owe changed ──────────────────────────────────────────────────────────────
-- What customers owed before p_from (the row with no period), and then, for each day or month from
-- p_from to p_to, what each kind of entry added to it (or, below nothing, took off it). It adds up
-- the same lines as app.customer_balances_as_at, so a period's end is the next one's start and the
-- last one's end is what that function says of p_to.
--
--   p_by         'day' or 'month': the period is the day itself, or the first of its month
--   p_customers  only these customers; null for all of them
--
-- A reversal is named after what it takes back: a refund cancelled is still a refund's row, less.
-- A receipt taken back is 'bounced' for a cheque and 'receipt_cancelled' otherwise. An advance or a
-- credit set against an invoice moves the customer's money from one account to the other and
-- changes nothing they owe the company, so nothing is left of it here; for a branch, it is what
-- settles the branch's invoice, on that day.
CREATE FUNCTION app.customer_balance_changes(p_from date, p_to date, p_by text, p_branch uuid DEFAULT NULL, p_customers uuid[] DEFAULT NULL)
  RETURNS TABLE (period date, kind text, amount numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan SET work_mem = '32MB'
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
  v_whole boolean := p_branch IS NULL AND v_scope IS NULL;
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'recovery_officer', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see what customers owe' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR p_by IS NULL OR p_by NOT IN ('day', 'month') THEN
    RAISE EXCEPTION 'a period is needed, by day or by month' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
    -- Added up by day and kind of entry first, a reversal by itself, so that only the few reversals
    -- are looked up by what they take back.
    WITH days AS (
      SELECT j.journal_date, j.source_type, j.reverses_journal_id, sum(l.debit - l.credit) AS amount
      FROM public.journal_lines l
      JOIN public.journals j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
      JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.tenant_id = v_tenant AND l.customer_id IS NOT NULL AND a.control_type IN ('ar', 'customer_advances')
        AND j.journal_date <= p_to AND v_whole
        AND (p_customers IS NULL OR l.customer_id = ANY (p_customers))
      GROUP BY j.journal_date, j.source_type, j.reverses_journal_id
    ),
    -- A branch: its invoices, and each day something was set against one or taken back, by the same
    -- dates as app.receivables_open_as_at.
    own AS (
      SELECT d.id, d.document_date, d.total
      FROM public.sales_documents d
      WHERE d.tenant_id = v_tenant AND d.kind = 'invoice' AND d.status = 'submitted' AND d.document_date <= p_to AND NOT v_whole
        AND (p_branch IS NULL OR d.branch_id = p_branch)
        AND (v_scope IS NULL OR d.branch_id = ANY (v_scope))
        AND (p_customers IS NULL OR d.customer_id = ANY (p_customers))
    ),
    paid AS (
      SELECT a.allocated_on, a.amount, a.voided_at IS NOT NULL AS voided, x.journal_date AS taken_on, r.status
      FROM public.receipt_allocations a
      JOIN own ON own.id = a.invoice_id
      JOIN public.receipts r ON r.tenant_id = a.tenant_id AND r.id = a.receipt_id
      LEFT JOIN public.journals x ON x.tenant_id = r.tenant_id AND x.reverses_journal_id = r.journal_id AND r.status IN ('bounced', 'cancelled')
      WHERE a.tenant_id = v_tenant AND a.posted_at IS NOT NULL
    ),
    written_off AS (
      SELECT o.write_off_date, o.cancel_date, w.amount
      FROM public.bad_debt_write_off_lines w
      JOIN own ON own.id = w.invoice_id
      JOIN public.bad_debt_write_offs o ON o.tenant_id = w.tenant_id AND o.id = w.write_off_id
      WHERE w.tenant_id = v_tenant
    ),
    entries (on_day, kind, amount) AS (
      SELECT e.journal_date,
        CASE WHEN o.source_type = 'receipt' THEN CASE WHEN r.status = 'bounced' THEN 'bounced' ELSE 'receipt_cancelled' END
             ELSE coalesce(o.source_type, e.source_type) END,
        e.amount
      FROM days e
      LEFT JOIN public.journals o ON o.tenant_id = v_tenant AND o.id = e.reverses_journal_id
      LEFT JOIN public.receipts r ON r.tenant_id = v_tenant AND r.id = o.source_id AND o.source_type = 'receipt'
      UNION ALL SELECT i.document_date, 'sales_invoice', i.total FROM own i
      UNION ALL SELECT p.allocated_on, 'receipt', -p.amount FROM paid p WHERE NOT p.voided OR p.taken_on IS NOT NULL
      UNION ALL SELECT p.taken_on, CASE WHEN p.status = 'bounced' THEN 'bounced' ELSE 'receipt_cancelled' END, p.amount FROM paid p WHERE p.voided AND p.taken_on IS NOT NULL
      UNION ALL SELECT c.allocated_on, 'credit_note', -c.amount FROM public.credit_note_allocations c JOIN own ON own.id = c.invoice_id WHERE c.tenant_id = v_tenant
      UNION ALL SELECT w.write_off_date, 'bad_debt', -w.amount FROM written_off w
      UNION ALL SELECT w.cancel_date, 'bad_debt', w.amount FROM written_off w WHERE w.cancel_date IS NOT NULL
    ),
    named AS (
      SELECT CASE WHEN n.on_day < p_from THEN NULL WHEN p_by = 'month' THEN date_trunc('month', n.on_day::timestamp)::date ELSE n.on_day END AS period,
        CASE WHEN n.on_day < p_from THEN 'before' ELSE n.kind END AS kind,
        n.amount
      FROM entries n
      WHERE n.on_day <= p_to
    )
    SELECT n.period, n.kind, sum(n.amount) FROM named n GROUP BY n.period, n.kind HAVING sum(n.amount) <> 0;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.customer_balance_changes(date, date, text, uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.customer_balance_changes(date, date, text, uuid, uuid[]) TO app_runtime;
--> statement-breakpoint

-- ── posted invoices dated after a day ───────────────────────────────────────────────────────────
-- An invoice may be dated ahead. It is owed from its own date, so on any day before it is in none
-- of the figures above, while app.receivables_open_all() (Aged receivables, which knows no day)
-- has it at once. This says how many there are and what they come to, so that a reader is told.
CREATE FUNCTION app.invoices_dated_after(p_on date, p_branch uuid DEFAULT NULL)
  RETURNS TABLE (invoices integer, amount numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_tenant uuid := app.tenant_id();
  v_role public.member_role := app.tenant_role();
  v_scope uuid[] := app.tenant_branch_ids();
BEGIN
  IF v_tenant IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'accountant', 'auditor', 'recovery_officer', 'sales_manager') THEN
    RAISE EXCEPTION 'not allowed to see what customers owe' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT count(*)::integer, coalesce(sum(d.total), 0)
    FROM public.sales_documents d
    WHERE d.tenant_id = v_tenant AND d.kind = 'invoice' AND d.status = 'submitted' AND d.document_date > p_on
      AND (p_branch IS NULL OR d.branch_id = p_branch)
      AND (v_scope IS NULL OR d.branch_id = ANY (v_scope));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invoices_dated_after(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invoices_dated_after(date, uuid) TO app_runtime;
