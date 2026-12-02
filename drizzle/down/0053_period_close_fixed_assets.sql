-- Reverses drizzle/0053_period_close_fixed_assets.sql. Never run automatically. Run it by hand, as
-- postgres, only after showing it to the founder and getting a yes. It refuses once any company has
-- closed a year, put an asset on the register or added a category: the journals those posted
-- cannot be removed, and would be left with nothing to say where they came from. Such a database
-- goes forward, not back. The account 4210 it gave existing companies is removed where nothing was
-- posted to it.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.year_closes) OR EXISTS (SELECT 1 FROM public.fixed_asset_categories) OR EXISTS (SELECT 1 FROM public.depreciation_runs) THEN
    RAISE EXCEPTION 'a year has been closed or fixed assets kept: 0053 cannot be reversed on this database';
  END IF;
  IF EXISTS (SELECT 1 FROM public.journal_lines l JOIN public.accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE a.control_type = 'asset_disposal') THEN
    RAISE EXCEPTION 'something was posted to Gain or loss on disposal of fixed assets: 0053 cannot be reversed on this database';
  END IF;
END $$;
DROP TRIGGER fiscal_periods_year_close ON public.fiscal_periods;
DROP FUNCTION app.check_period_unlock_year_closed();
DROP FUNCTION app.audit_reserved_depreciation(text);
DROP FUNCTION app.audit_reserved_fixed_asset_category(text);
DROP FUNCTION app.audit_reserved_fixed_asset(text);
DROP FUNCTION app.audit_reserved_year_close(text);
DROP FUNCTION app.document_type_ad();
DROP FUNCTION app.document_type_dp();
DROP FUNCTION app.document_type_yc();
DROP FUNCTION app.journal_backed_asset_disposal(public.journals);
DROP FUNCTION app.reversal_backed_depreciation_run(public.journals, public.journals);
DROP FUNCTION app.journal_backed_depreciation_run(public.journals);
DROP FUNCTION app.reversal_backed_year_close(public.journals, public.journals);
DROP FUNCTION app.journal_backed_year_close(public.journals);
DELETE FROM public.accounts a WHERE a.code = '4210' AND a.control_type = 'asset_disposal';
DROP FUNCTION app.chart_extra_asset_disposal();
DROP FUNCTION app.dispose_fixed_asset(uuid, uuid, date, text, numeric, uuid, text);
DROP FUNCTION app.cancel_depreciation_run(uuid, text);
DROP FUNCTION app.run_depreciation(date);
DROP FUNCTION app.depreciation_due(uuid, date);
DROP FUNCTION app.remove_fixed_asset(uuid, text);
DROP FUNCTION app.register_fixed_asset(uuid, uuid, text, uuid, date, numeric, integer, numeric, uuid, numeric);
DROP FUNCTION app.add_usual_fixed_asset_categories();
DROP FUNCTION app.add_fixed_asset_category(text, uuid, uuid, uuid);
DROP FUNCTION app.fixed_asset_account(uuid, uuid, text);
DROP FUNCTION app.undo_fiscal_year_close(date, text);
DROP FUNCTION app.close_fiscal_year(date);
DROP FUNCTION app.period_close_checklist(date);
DROP FUNCTION app.books_close_today();
DROP FUNCTION app.books_close_may_write(text[]);
DROP TABLE public.fixed_asset_disposals;
DROP TABLE public.depreciation_run_lines;
DROP TABLE public.depreciation_runs;
DROP TABLE public.fixed_assets;
DROP TABLE public.fixed_asset_categories;
DROP TABLE public.year_closes;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796240823707;
COMMIT;
