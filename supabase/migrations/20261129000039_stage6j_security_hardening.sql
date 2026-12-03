-- ============================================================================
-- NIDO Stage 6J: Security Hardening for Transaction Settings & Report Center
--   1. Separate `finance` vs `configuration` permissions on sensitive financial
--      tables (`organization_bank_accounts`, `organization_digital_signatures`)
--      and the private `organization-signatures` Storage bucket.
--   2. Add audit trail triggers on sensitive bank & signature changes into
--      `public.nido_provisioning_audit` (without logging raw account numbers).
--   3. Harden `process_due_scheduled_reports` so `next_run_at` always advances
--      past `p_now` (preventing duplicate catch-up executions on repeated runs).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Strict Finance-Only RLS on Sensitive Bank Accounts & Digital Signatures
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS org_bank_accounts_select ON public.organization_bank_accounts;
CREATE POLICY org_bank_accounts_select ON public.organization_bank_accounts
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND app.has_nido_permission('finance', 'view')
  );

DROP POLICY IF EXISTS org_bank_accounts_write ON public.organization_bank_accounts;
CREATE POLICY org_bank_accounts_write ON public.organization_bank_accounts
  FOR ALL TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('finance', 'edit'))
  )
  WITH CHECK (
    app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('finance', 'edit'))
  );

DROP POLICY IF EXISTS org_signatures_select ON public.organization_digital_signatures;
CREATE POLICY org_signatures_select ON public.organization_digital_signatures
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND app.has_nido_permission('finance', 'view')
  );

DROP POLICY IF EXISTS org_signatures_write ON public.organization_digital_signatures;
CREATE POLICY org_signatures_write ON public.organization_digital_signatures
  FOR ALL TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('finance', 'edit'))
  )
  WITH CHECK (
    app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('finance', 'edit'))
  );

DROP POLICY IF EXISTS org_signatures_storage_select ON storage.objects;
CREATE POLICY org_signatures_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'organization-signatures'
    AND app.is_nido_internal()
    AND app.has_nido_permission('finance', 'view')
  );

DROP POLICY IF EXISTS org_signatures_storage_insert ON storage.objects;
CREATE POLICY org_signatures_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'organization-signatures'
    AND app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('finance', 'edit'))
  );

DROP POLICY IF EXISTS org_signatures_storage_delete ON storage.objects;
CREATE POLICY org_signatures_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'organization-signatures'
    AND app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'configure') OR app.has_nido_permission('finance', 'edit'))
  );

-- ----------------------------------------------------------------------------
-- 2. Audit Triggers for Sensitive Transaction Settings (No Raw Secrets Logged)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_sensitive_transaction_setting_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_record_id uuid;
  v_event_type text;
  v_label text;
BEGIN
  IF TG_TABLE_NAME = 'organization_bank_accounts' THEN
    v_event_type := 'bank_account_change';
    v_record_id := COALESCE(NEW.id, OLD.id);
    v_label := COALESCE(NEW.bank_name, OLD.bank_name, 'Bank Account');
  ELSE
    v_event_type := 'digital_signature_change';
    v_record_id := COALESCE(NEW.id, OLD.id);
    v_label := COALESCE(NEW.signature_name, OLD.signature_name, 'Digital Signature');
  END IF;

  INSERT INTO public.nido_provisioning_audit (
    event_type,
    outcome,
    actor_auth_user_id,
    target_scope,
    details
  ) VALUES (
    v_event_type,
    'success',
    auth.uid(),
    'nido_internal',
    jsonb_build_object(
      'table', TG_TABLE_NAME,
      'operation', TG_OP,
      'record_id', v_record_id,
      'label', v_label
    )
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_org_bank_accounts ON public.organization_bank_accounts;
CREATE TRIGGER trg_audit_org_bank_accounts
  AFTER INSERT OR UPDATE OR DELETE ON public.organization_bank_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_sensitive_transaction_setting_change();

DROP TRIGGER IF EXISTS trg_audit_org_digital_signatures ON public.organization_digital_signatures;
CREATE TRIGGER trg_audit_org_digital_signatures
  AFTER INSERT OR UPDATE OR DELETE ON public.organization_digital_signatures
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_sensitive_transaction_setting_change();

-- ----------------------------------------------------------------------------
-- 3. Harden process_due_scheduled_reports to Advance Strictly Past p_now
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_due_scheduled_reports(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rep public.saved_reports%ROWTYPE;
  v_base timestamptz;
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
    v_base := GREATEST(v_rep.next_run_at, p_now);
    v_next := CASE v_rep.frequency
      WHEN 'Daily' THEN v_base + interval '1 day'
      WHEN 'Weekly' THEN v_base + interval '7 days'
      ELSE v_base + interval '1 month'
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
