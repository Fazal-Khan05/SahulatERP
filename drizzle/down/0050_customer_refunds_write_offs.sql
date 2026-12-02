-- Reverses drizzle/0050_customer_refunds_write_offs.sql. Never run automatically. Run it by hand,
-- as postgres, only after showing it to the founder and getting a yes. It refuses once any company
-- has recorded a refund or a write-off, or posted to the Bad debts account: those journals cannot
-- be removed. Such a database goes forward, not back. It puts back app.receivable_items as
-- drizzle/0025_credit_notes.sql wrote it and app.receivables_open_all as drizzle/0043_performance.sql
-- wrote it.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.customer_refunds) OR EXISTS (SELECT 1 FROM public.bad_debt_write_offs)
     OR EXISTS (SELECT 1 FROM public.journal_lines l JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE a.control_type = 'bad_debts') THEN
    RAISE EXCEPTION 'refunds or write-offs have been recorded: 0050 cannot be reversed on this database';
  END IF;
END $$;
DROP TRIGGER opening_entries_written_off ON public.opening_entries;
DROP FUNCTION app.check_opening_not_written_off();
DROP TRIGGER sales_documents_write_offs ON public.sales_documents;
DROP FUNCTION app.check_credit_note_not_written_off();
DELETE FROM public.accounts a WHERE a.code = '5340' AND a.control_type = 'bad_debts';
DROP FUNCTION app.chart_extra_bad_debts();
DROP FUNCTION app.audit_reserved_bad_debt(text);
DROP FUNCTION app.audit_reserved_customer_refund(text);
DROP FUNCTION app.document_type_bd();
DROP FUNCTION app.document_type_cr();
DROP FUNCTION app.reversal_backed_bad_debt(public.journals, public.journals);
DROP FUNCTION app.journal_backed_bad_debt(public.journals);
DROP FUNCTION app.reversal_backed_customer_refund(public.journals, public.journals);
DROP FUNCTION app.journal_backed_customer_refund(public.journals);
CREATE OR REPLACE FUNCTION app.receivables_open_all()
  RETURNS TABLE (customer_id uuid, kind text, id uuid, number text, document_date date, due_date date, total numeric, settled numeric, outstanding numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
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
  RETURN QUERY
    WITH paid AS (
      SELECT a.invoice_id, a.opening_balance_id, sum(a.amount) AS amount
      FROM public.receipt_allocations a
      WHERE a.tenant_id = v_tenant AND a.posted_at IS NOT NULL AND a.voided_at IS NULL
      GROUP BY a.invoice_id, a.opening_balance_id
    ),
    credited AS (
      SELECT c.invoice_id, c.opening_balance_id, sum(c.amount) AS amount
      FROM public.credit_note_allocations c
      WHERE c.tenant_id = v_tenant
      GROUP BY c.invoice_id, c.opening_balance_id
    ),
    items AS (
      SELECT d.customer_id, 'invoice'::text AS kind, d.id, d.number, d.document_date, coalesce(d.due_date, d.document_date) AS due_date, d.branch_id, d.total,
        coalesce(p.amount, 0) + coalesce(c.amount, 0) AS settled
      FROM public.sales_documents d
      LEFT JOIN paid p ON p.invoice_id = d.id
      LEFT JOIN credited c ON c.invoice_id = d.id
      WHERE d.tenant_id = v_tenant AND d.kind = 'invoice' AND d.status = 'submitted'
      UNION ALL
      SELECT b.customer_id, 'opening'::text, b.id, b.document_number, b.document_date, coalesce(b.due_date, b.document_date), NULL::uuid, b.debit,
        coalesce(p.amount, 0) + coalesce(c.amount, 0)
      FROM public.opening_balances b
      JOIN public.opening_entries e ON e.tenant_id = b.tenant_id AND e.id = b.opening_entry_id
      LEFT JOIN paid p ON p.opening_balance_id = b.id
      LEFT JOIN credited c ON c.opening_balance_id = b.id
      WHERE b.tenant_id = v_tenant AND b.customer_id IS NOT NULL AND b.kind = 'receivable' AND e.status = 'posted'
    )
    SELECT i.customer_id, i.kind, i.id, i.number, i.document_date, i.due_date, i.total, i.settled, i.total - i.settled
    FROM items i
    WHERE i.total > i.settled AND (v_scope IS NULL OR i.branch_id = ANY (v_scope))
    ORDER BY i.customer_id, i.due_date, i.document_date, i.number;
END $$;
CREATE OR REPLACE FUNCTION app.receivable_items(p_tenant uuid, p_customer uuid)
  RETURNS TABLE (kind text, id uuid, number text, document_date date, due_date date, branch_id uuid, total numeric, settled numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT 'invoice'::text, d.id, d.number, d.document_date, coalesce(d.due_date, d.document_date), d.branch_id, d.total,
      coalesce((
        SELECT sum(a.amount) FROM public.receipt_allocations a
        WHERE a.tenant_id = d.tenant_id AND a.invoice_id = d.id AND a.posted_at IS NOT NULL AND a.voided_at IS NULL), 0)
      + coalesce((
        SELECT sum(c.amount) FROM public.credit_note_allocations c
        WHERE c.tenant_id = d.tenant_id AND c.invoice_id = d.id), 0)
    FROM public.sales_documents d
    WHERE d.tenant_id = p_tenant AND d.customer_id = p_customer AND d.kind = 'invoice' AND d.status = 'submitted'
    UNION ALL
    SELECT 'opening'::text, b.id, b.document_number, b.document_date, coalesce(b.due_date, b.document_date), NULL::uuid, b.debit,
      coalesce((
        SELECT sum(a.amount) FROM public.receipt_allocations a
        WHERE a.tenant_id = b.tenant_id AND a.opening_balance_id = b.id AND a.posted_at IS NOT NULL AND a.voided_at IS NULL), 0)
      + coalesce((
        SELECT sum(c.amount) FROM public.credit_note_allocations c
        WHERE c.tenant_id = b.tenant_id AND c.opening_balance_id = b.id), 0)
    FROM public.opening_balances b
    JOIN public.opening_entries e ON e.tenant_id = b.tenant_id AND e.id = b.opening_entry_id
    WHERE b.tenant_id = p_tenant AND b.customer_id = p_customer AND b.kind = 'receivable' AND e.status = 'posted'
  $$;
DROP FUNCTION app.undo_bad_debt_write_off(uuid, date, text);
DROP FUNCTION app.record_bad_debt_write_off(uuid, uuid, date, text, jsonb);
DROP TRIGGER receipts_refunds ON public.receipts;
DROP FUNCTION app.check_refunded_receipt();
DROP TRIGGER credit_note_allocations_refunds ON public.credit_note_allocations;
DROP FUNCTION app.check_refunded_credit_allocation();
DROP TRIGGER receipt_allocations_refunds ON public.receipt_allocations;
DROP FUNCTION app.check_refunded_receipt_allocation();
DROP FUNCTION app.cancel_customer_refund(uuid, date, text);
DROP FUNCTION app.record_customer_refund(uuid, uuid, date, uuid, numeric, text, text);
DROP FUNCTION app.customer_refundable(uuid);
DROP FUNCTION app.customer_credit_sources(uuid, uuid, date);
DROP FUNCTION app.reverse_customer_journal(uuid, date, text, text);
DROP FUNCTION app.customer_side_may_write(date);
DROP TABLE public.bad_debt_write_off_lines;
DROP TABLE public.bad_debt_write_offs;
DROP TABLE public.customer_refund_sources;
DROP TABLE public.customer_refunds;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796224941353;
COMMIT;
