-- Reverses drizzle/0051_branch_transfers_members.sql. Never run automatically. Run it by hand, as
-- postgres, only after showing it to the founder and getting a yes. It refuses once any company
-- has sent stock between branches or posted to Stock moving between branches: those stock moves
-- and journals cannot be removed, and would be left with nothing to say where they came from.
-- Such a database goes forward, not back. Changes made to members stay as they are.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.stock_branch_transfers)
     OR EXISTS (SELECT 1 FROM public.journal_lines l JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE a.control_type = 'branch_transfers') THEN
    RAISE EXCEPTION 'stock has been sent between branches: 0050 cannot be reversed on this database';
  END IF;
END $$;
DROP FUNCTION app.set_member_active(uuid, boolean);
DROP FUNCTION app.change_member(uuid, public.member_role, uuid[]);
DROP FUNCTION app.other_active_owner(uuid, uuid);
DROP FUNCTION app.member_to_change(uuid);
DROP FUNCTION app.audit_reserved_member(text);
DROP FUNCTION app.audit_reserved_stock_branch_transfer(text);
DROP FUNCTION app.document_type_bt();
DROP FUNCTION app.journal_backed_stock_branch_receipt(public.journals);
DROP FUNCTION app.journal_backed_stock_branch_transfer(public.journals);
DROP FUNCTION app.receive_branch_transfer(uuid, date);
DROP FUNCTION app.send_branch_transfer(uuid, uuid, uuid, date, text, jsonb);
DROP FUNCTION app.branch_transfer_places();
DROP TRIGGER journal_lines_branch_transfers_account ON public.journal_lines;
DROP FUNCTION app.journal_lines_branch_transfers_account();
DELETE FROM public.accounts a WHERE a.control_type = 'branch_transfers' AND a.code = '1320'
  AND NOT EXISTS (SELECT 1 FROM public.journal_lines l WHERE l.tenant_id = a.tenant_id AND l.account_id = a.id);
DROP FUNCTION app.chart_extra_stock_between_branches();
DROP TABLE public.stock_branch_transfer_lines;
DROP TABLE public.stock_branch_transfers;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796228250806;
COMMIT;
