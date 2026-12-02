-- Reverses drizzle/0050_supplier_side.sql. Never run automatically. Run it by hand, as postgres, only
-- after showing it to the founder and getting a yes. It refuses once any company has written a
-- cheque, set a payment against an opening bill, or recorded money back from a supplier: the
-- journals those posted cannot be removed, and would be left with nothing to say where they came
-- from. Such a database goes forward, not back. The account 2160 it gave existing companies is
-- removed where nothing was posted to it.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.supplier_cheques) OR EXISTS (SELECT 1 FROM public.supplier_opening_settlements) OR EXISTS (SELECT 1 FROM public.supplier_refunds) THEN
    RAISE EXCEPTION 'cheques, opening settlements or money back have been recorded: 0050 cannot be reversed on this database';
  END IF;
  IF EXISTS (SELECT 1 FROM public.journal_lines l JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE a.control_type = 'cheques_issued') THEN
    RAISE EXCEPTION 'something was posted to Cheques issued, not yet presented: 0050 cannot be reversed on this database';
  END IF;
END $$;
DROP TRIGGER accounts_supplier_cheques_waiting ON public.accounts;
DROP TRIGGER opening_entries_supplier_payments ON public.opening_entries;
DROP TRIGGER supplier_payments_opening_settled ON public.supplier_payments;
DROP TRIGGER supplier_payments_cancelled_extras ON public.supplier_payments;
DROP TRIGGER supplier_payments_extras ON public.supplier_payments;
DROP TRIGGER supplier_return_allocations_left ON public.supplier_return_allocations;
DROP TRIGGER supplier_payment_allocations_left ON public.supplier_payment_allocations;
DROP FUNCTION app.cancel_supplier_refund(uuid, date, text);
DROP FUNCTION app.record_supplier_refund(uuid, date, uuid, uuid, uuid, text, text, jsonb);
DROP FUNCTION app.settle_supplier_opening(uuid, date, jsonb);
DROP FUNCTION app.stop_supplier_cheque(uuid, date, text);
DROP FUNCTION app.clear_supplier_cheque(uuid, date);
DROP FUNCTION app.post_supplier_cheque_payment(uuid);
DROP FUNCTION app.audit_reserved_supplier_side(text);
DROP FUNCTION app.reversal_backed_supplier_refund(public.journals, public.journals);
DROP FUNCTION app.journal_backed_supplier_refund(public.journals);
DROP FUNCTION app.reversal_backed_supplier_opening_settlement(public.journals, public.journals);
DROP FUNCTION app.journal_backed_supplier_opening_settlement(public.journals);
DROP FUNCTION app.journal_backed_supplier_cheque_clearance(public.journals);
DROP FUNCTION app.document_type_rs();
DELETE FROM public.accounts a WHERE a.code = '2160' AND a.control_type = 'cheques_issued';
DROP FUNCTION app.chart_extra_cheques_issued();
DROP FUNCTION app.check_account_no_cheque_waiting();
DROP FUNCTION app.check_opening_not_paid_to_suppliers();
DROP FUNCTION app.check_supplier_opening_settled();
DROP FUNCTION app.supplier_payment_cancelled();
DROP FUNCTION app.check_supplier_payment_extras();
DROP TABLE public.supplier_refund_sources;
DROP TABLE public.supplier_refunds;
DROP TABLE public.supplier_opening_settlements;
DROP TABLE public.supplier_cheques;
DROP FUNCTION app.refuse_supplier_refund_source_change();
DROP FUNCTION app.check_supplier_refund();
DROP FUNCTION app.check_supplier_opening_settlement();
DROP FUNCTION app.check_left_after_refund_source();
DROP FUNCTION app.check_supplier_cheque();
DROP FUNCTION app.check_return_left_after_allocation();
DROP FUNCTION app.check_payment_left_after_allocation();
DROP FUNCTION app.opening_payable_owed(uuid, uuid);
DROP FUNCTION app.supplier_return_left(uuid, uuid);
DROP FUNCTION app.supplier_payment_left(uuid, uuid);
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796224265606;
COMMIT;
