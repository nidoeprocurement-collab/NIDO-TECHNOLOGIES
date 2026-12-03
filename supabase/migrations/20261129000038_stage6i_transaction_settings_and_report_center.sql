-- ============================================================================
-- NIDO Stage 6I: Transaction Settings (Separated Sensitive vs General) &
-- Report Center Persistence + Scheduled Execution History
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1A. Sensitive Finance Configuration: Bank Accounts & Digital Signatures
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organization_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE CASCADE,
  account_holder_name text NOT NULL,
  bank_name text NOT NULL,
  branch_name text NOT NULL DEFAULT '',
  account_number text NOT NULL,
  ifsc_code text NOT NULL,
  swift_code text NOT NULL DEFAULT '',
  account_type text NOT NULL DEFAULT 'Current' CHECK (account_type IN ('Current', 'Savings')),
  bank_address text NOT NULL DEFAULT '',
  upi_id text NOT NULL DEFAULT '',
  payment_instructions text NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.organization_digital_signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE CASCADE,
  signature_name text NOT NULL,
  authorized_person text NOT NULL,
  designation text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  storage_path text NULL,
  is_active boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.organization_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_digital_signatures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organization_bank_accounts, public.organization_digital_signatures FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organization_bank_accounts, public.organization_digital_signatures TO authenticated;
GRANT ALL ON TABLE public.organization_bank_accounts, public.organization_digital_signatures TO service_role;

DROP POLICY IF EXISTS org_bank_accounts_select ON public.organization_bank_accounts;
CREATE POLICY org_bank_accounts_select ON public.organization_bank_accounts FOR SELECT TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('configuration', 'view')));

DROP POLICY IF EXISTS org_bank_accounts_write ON public.organization_bank_accounts;
CREATE POLICY org_bank_accounts_write ON public.organization_bank_accounts FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('configuration', 'configure')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('configuration', 'configure')));

DROP POLICY IF EXISTS org_signatures_select ON public.organization_digital_signatures;
CREATE POLICY org_signatures_select ON public.organization_digital_signatures FOR SELECT TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('configuration', 'view')));

DROP POLICY IF EXISTS org_signatures_write ON public.organization_digital_signatures;
CREATE POLICY org_signatures_write ON public.organization_digital_signatures FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('configuration', 'configure')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('configuration', 'configure')));

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'organization-signatures',
  'organization-signatures',
  false,
  2097152,
  ARRAY['image/png', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 2097152,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS org_signatures_storage_select ON storage.objects;
CREATE POLICY org_signatures_storage_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'organization-signatures' AND app.is_nido_internal() AND (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('configuration', 'view')));

DROP POLICY IF EXISTS org_signatures_storage_insert ON storage.objects;
CREATE POLICY org_signatures_storage_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'organization-signatures' AND app.is_nido_internal() AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('configuration', 'configure')));

DROP POLICY IF EXISTS org_signatures_storage_delete ON storage.objects;
CREATE POLICY org_signatures_storage_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'organization-signatures' AND app.is_nido_internal() AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('configuration', 'configure')));

-- ----------------------------------------------------------------------------
-- 1B. General Document Configuration (Terms, Footers, Templates, Assignments)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organization_document_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE CASCADE,
  setting_kind text NOT NULL CHECK (setting_kind IN ('document_terms', 'email_template', 'signature_assignment', 'document_footer')),
  setting_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  current_version integer NOT NULL DEFAULT 1,
  is_enabled boolean NOT NULL DEFAULT true,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (nido_org_id, setting_kind, setting_key)
);

ALTER TABLE public.organization_document_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organization_document_settings FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organization_document_settings TO authenticated;
GRANT ALL ON TABLE public.organization_document_settings TO service_role;

DROP POLICY IF EXISTS org_doc_settings_select ON public.organization_document_settings;
CREATE POLICY org_doc_settings_select ON public.organization_document_settings FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('configuration', 'view') OR app.has_nido_permission('sales', 'view') OR app.has_nido_permission('purchases', 'view'))
  );

DROP POLICY IF EXISTS org_doc_settings_write ON public.organization_document_settings;
CREATE POLICY org_doc_settings_write ON public.organization_document_settings FOR ALL TO authenticated
  USING (app.is_nido_internal() AND app.has_nido_permission('configuration', 'configure'))
  WITH CHECK (app.is_nido_internal() AND app.has_nido_permission('configuration', 'configure'));

-- ----------------------------------------------------------------------------
-- 2. Report Center: Saved Reports, Schedules, and Execution History
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.saved_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE SET NULL,
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  report_type text NOT NULL,
  module text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_scheduled boolean NOT NULL DEFAULT false,
  frequency text NULL CHECK (frequency IS NULL OR frequency IN ('Daily', 'Weekly', 'Monthly')),
  schedule_status text NOT NULL DEFAULT 'Active' CHECK (schedule_status IN ('Active', 'Paused')),
  next_run_at timestamptz NULL,
  last_run_at timestamptz NULL,
  recipients jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.report_execution_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NULL REFERENCES public.saved_reports(id) ON DELETE SET NULL,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  report_name text NOT NULL,
  report_type text NOT NULL,
  module text NOT NULL,
  format text NOT NULL DEFAULT 'CSV',
  delivery text NOT NULL DEFAULT 'Download',
  status text NOT NULL DEFAULT 'Completed',
  row_count integer NOT NULL DEFAULT 0,
  error_message text NULL,
  executed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.saved_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_execution_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.saved_reports, public.report_execution_history FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.saved_reports TO authenticated;
GRANT SELECT, INSERT ON TABLE public.report_execution_history TO authenticated;
GRANT ALL ON TABLE public.saved_reports, public.report_execution_history TO service_role;

DROP POLICY IF EXISTS saved_reports_select ON public.saved_reports;
CREATE POLICY saved_reports_select ON public.saved_reports FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND (app.has_nido_permission('reports', 'view') OR owner_user_id = auth.uid()))
    OR (client_id IS NOT NULL AND client_id = app.current_client_id() AND owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS saved_reports_write ON public.saved_reports;
CREATE POLICY saved_reports_write ON public.saved_reports FOR ALL TO authenticated
  USING (
    owner_user_id = auth.uid()
    AND (app.is_nido_internal() OR (client_id IS NOT NULL AND client_id = app.current_client_id()))
  )
  WITH CHECK (
    owner_user_id = auth.uid()
    AND (app.is_nido_internal() OR (client_id IS NOT NULL AND client_id = app.current_client_id()))
  );

DROP POLICY IF EXISTS report_exec_history_select ON public.report_execution_history;
CREATE POLICY report_exec_history_select ON public.report_execution_history FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND (app.has_nido_permission('reports', 'view') OR owner_user_id = auth.uid()))
    OR (client_id IS NOT NULL AND client_id = app.current_client_id() AND owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS report_exec_history_insert ON public.report_execution_history;
CREATE POLICY report_exec_history_insert ON public.report_execution_history FOR INSERT TO authenticated
  WITH CHECK (
    owner_user_id = auth.uid()
    AND (app.is_nido_internal() OR (client_id IS NOT NULL AND client_id = app.current_client_id()))
  );

CREATE OR REPLACE FUNCTION public.process_due_scheduled_reports(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rep public.saved_reports%ROWTYPE;
  v_next timestamptz;
  v_count integer := 0;
BEGIN
  FOR v_rep IN
    SELECT *
    FROM public.saved_reports
    WHERE is_scheduled = true
      AND schedule_status = 'Active'
      AND next_run_at IS NOT NULL
      AND next_run_at <= p_now
    FOR UPDATE SKIP LOCKED
  LOOP
    v_next := CASE v_rep.frequency
      WHEN 'Daily' THEN v_rep.next_run_at + interval '1 day'
      WHEN 'Weekly' THEN v_rep.next_run_at + interval '7 days'
      ELSE v_rep.next_run_at + interval '1 month'
    END;

    INSERT INTO public.report_execution_history (
      report_id, owner_user_id, client_id, report_name, report_type, module,
      format, delivery, status, row_count, error_message, executed_at
    ) VALUES (
      v_rep.id, v_rep.owner_user_id, v_rep.client_id, v_rep.title, v_rep.report_type, v_rep.module,
      'CSV',
      CASE WHEN jsonb_array_length(COALESCE(v_rep.recipients, '[]'::jsonb)) > 0 THEN 'Email' ELSE 'Scheduled' END,
      CASE WHEN jsonb_array_length(COALESCE(v_rep.recipients, '[]'::jsonb)) > 0 THEN 'Failed - Email Provider Not Configured' ELSE 'Completed' END,
      0,
      CASE WHEN jsonb_array_length(COALESCE(v_rep.recipients, '[]'::jsonb)) > 0 THEN 'Email delivery provider is not configured.' ELSE NULL END,
      p_now
    );

    UPDATE public.saved_reports
    SET last_run_at = p_now,
        next_run_at = v_next,
        updated_at = now()
    WHERE id = v_rep.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.process_due_scheduled_reports(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_due_scheduled_reports(timestamptz) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'nido_process_due_scheduled_reports') THEN
      PERFORM cron.schedule(
        'nido_process_due_scheduled_reports',
        '*/15 * * * *',
        'SELECT public.process_due_scheduled_reports();'
      );
    END IF;
  END IF;
END;
$$;
