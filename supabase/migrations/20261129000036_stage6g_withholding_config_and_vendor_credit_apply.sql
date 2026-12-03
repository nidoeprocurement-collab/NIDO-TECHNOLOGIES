-- ============================================================================
-- NIDO Stage 6G: Withholding Config Validation RPC & Atomic Vendor Credit Apply
-- ============================================================================

ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS applied_amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (applied_amount >= 0);

CREATE TABLE IF NOT EXISTS public.vendor_credit_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id uuid NOT NULL REFERENCES public.credit_notes(id) ON DELETE RESTRICT,
  bill_id uuid NOT NULL REFERENCES public.vendor_bills(id) ON DELETE RESTRICT,
  vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  applied_amount numeric(12, 2) NOT NULL CHECK (applied_amount > 0),
  idempotency_key text NULL UNIQUE,
  applied_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  applied_by_name text NOT NULL DEFAULT 'Finance Team',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vendor_credit_applications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vendor_credit_applications FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.vendor_credit_applications TO authenticated;
GRANT ALL ON TABLE public.vendor_credit_applications TO service_role;

DROP POLICY IF EXISTS vendor_credit_applications_select ON public.vendor_credit_applications;
CREATE POLICY vendor_credit_applications_select ON public.vendor_credit_applications
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('purchases', 'view'))
  );

-- ----------------------------------------------------------------------------
-- 1. Server-Validated Withholding Rules Configuration RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_withholding_rules_atomic(
  p_rules jsonb,
  p_actor_name text DEFAULT 'Admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org_id uuid;
  v_existing_settings jsonb;
  v_rule jsonb;
  v_class text;
  v_type text;
  v_section text;
  v_rate numeric;
  v_base text;
  v_enabled boolean;
  v_seen_active text[] := ARRAY[]::text[];
  v_active_key text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NOT app.has_nido_permission('configuration', 'configure') THEN
    RAISE EXCEPTION 'Forbidden: configuration.configure permission required' USING ERRCODE = '42501';
  END IF;

  IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' THEN
    RAISE EXCEPTION 'Withholding rules must be a JSON array' USING ERRCODE = '22023';
  END IF;

  FOR v_rule IN SELECT * FROM jsonb_array_elements(p_rules)
  LOOP
    v_class := lower(btrim(COALESCE(v_rule->>'transactionClassification', '')));
    v_type := lower(btrim(COALESCE(v_rule->>'withholdingType', '')));
    v_section := btrim(COALESCE(v_rule->>'sectionCode', ''));
    v_rate := COALESCE((v_rule->>'ratePct')::numeric, -1);
    v_base := lower(btrim(COALESCE(v_rule->>'baseType', 'taxable')));
    v_enabled := COALESCE((v_rule->>'enabled')::boolean, false);

    IF v_class NOT IN ('client_credit_note', 'client_debit_note', 'vendor_credit_note', 'vendor_debit_note') THEN
      RAISE EXCEPTION 'Invalid transactionClassification: %', v_class USING ERRCODE = '22023';
    END IF;
    IF v_type NOT IN ('tds', 'tcs') THEN
      RAISE EXCEPTION 'Invalid withholdingType: %', v_type USING ERRCODE = '22023';
    END IF;
    IF v_section = '' THEN
      RAISE EXCEPTION 'Section / category code is required' USING ERRCODE = '22023';
    END IF;
    IF v_rate < 0 OR v_rate > 100 THEN
      RAISE EXCEPTION 'Withholding rate must be between 0 and 100' USING ERRCODE = '22023';
    END IF;
    IF v_base NOT IN ('taxable', 'gross') THEN
      RAISE EXCEPTION 'Invalid baseType: %', v_base USING ERRCODE = '22023';
    END IF;

    IF v_enabled THEN
      v_active_key := v_class || '|' || v_type || '|' || lower(v_section);
      IF v_active_key = ANY(v_seen_active) THEN
        RAISE EXCEPTION 'Duplicate active withholding rule for % (%)', v_class, v_section USING ERRCODE = '23505';
      END IF;
      v_seen_active := array_append(v_seen_active, v_active_key);
    END IF;
  END LOOP;

  SELECT id INTO v_org_id
  FROM public.nido_organizations
  ORDER BY is_default DESC, created_at ASC
  LIMIT 1;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Default NIDO organization not found' USING ERRCODE = '23503';
  END IF;

  SELECT settings INTO v_existing_settings
  FROM public.organization_settings
  WHERE scope_type = 'nido_org' AND nido_org_id = v_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.organization_settings (scope_type, nido_org_id, settings, updated_by)
    VALUES (
      'nido_org',
      v_org_id,
      jsonb_build_object('taxEngine', jsonb_build_object('withholdingRules', p_rules)),
      v_uid
    );
  ELSE
    UPDATE public.organization_settings
    SET settings = jsonb_set(
          COALESCE(v_existing_settings, '{}'::jsonb),
          '{taxEngine,withholdingRules}',
          p_rules,
          true
        ),
        updated_by = v_uid,
        updated_at = now()
    WHERE scope_type = 'nido_org' AND nido_org_id = v_org_id;
  END IF;

  RETURN p_rules;
END;
$$;

REVOKE ALL ON FUNCTION public.save_withholding_rules_atomic(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_withholding_rules_atomic(jsonb, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Atomic Vendor Credit Application RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_vendor_credit_atomic(
  p_credit_note_id uuid,
  p_bill_id uuid,
  p_amount numeric DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_actor_name text DEFAULT 'Finance Team'
)
RETURNS public.vendor_credit_applications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing public.vendor_credit_applications%ROWTYPE;
  v_cn public.credit_notes%ROWTYPE;
  v_bill public.vendor_bills%ROWTYPE;
  v_credit_total numeric(12, 2);
  v_available_credit numeric(12, 2);
  v_bill_outstanding numeric(12, 2);
  v_apply_amount numeric(12, 2);
  v_new_cn_applied numeric(12, 2);
  v_new_cn_status text;
  v_new_bill_paid numeric(12, 2);
  v_new_bill_status text;
  v_app public.vendor_credit_applications%ROWTYPE;
  v_actor text := COALESCE(NULLIF(btrim(p_actor_name), ''), 'Finance Team');
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO finance authorization required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    app.has_nido_permission('finance', 'edit')
    OR app.has_nido_permission('finance', 'create')
    OR app.has_nido_permission('purchases', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: missing finance/purchases write permission' USING ERRCODE = '42501';
  END IF;

  IF btrim(COALESCE(p_idempotency_key, '')) <> '' THEN
    SELECT * INTO v_existing
    FROM public.vendor_credit_applications
    WHERE idempotency_key = btrim(p_idempotency_key);
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT * INTO v_cn FROM public.credit_notes WHERE id = p_credit_note_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vendor credit not found' USING ERRCODE = '23503';
  END IF;
  IF v_cn.party_type <> 'vendor' THEN
    RAISE EXCEPTION 'Only vendor credit notes can be applied to vendor bills' USING ERRCODE = '22023';
  END IF;
  IF v_cn.status IN ('Draft', 'Cancelled') THEN
    RAISE EXCEPTION 'Cannot apply a % vendor credit to a bill', v_cn.status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_bill FROM public.vendor_bills WHERE id = p_bill_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vendor bill not found' USING ERRCODE = '23503';
  END IF;
  IF v_bill.status = 'Cancelled' THEN
    RAISE EXCEPTION 'Cannot apply vendor credit to a cancelled bill' USING ERRCODE = '22023';
  END IF;

  IF v_cn.vendor_id IS NOT NULL AND v_bill.vendor_id IS NOT NULL AND v_cn.vendor_id <> v_bill.vendor_id THEN
    RAISE EXCEPTION 'Forbidden: cross-vendor credit application is not permitted' USING ERRCODE = '42501';
  END IF;

  v_credit_total := COALESCE(NULLIF(v_cn.net_settlement_amount, 0), v_cn.total_amount);
  v_available_credit := GREATEST(0, ROUND(v_credit_total - COALESCE(v_cn.applied_amount, 0), 2));
  v_bill_outstanding := GREATEST(0, ROUND(v_bill.grand_total - COALESCE(v_bill.tds_amount, 0) - COALESCE(v_bill.amount_paid, 0), 2));

  IF v_available_credit <= 0 THEN
    RAISE EXCEPTION 'No remaining unapplied credit available on %', v_cn.credit_note_number USING ERRCODE = '22023';
  END IF;
  IF v_bill_outstanding <= 0 THEN
    RAISE EXCEPTION 'Vendor bill % has no remaining outstanding balance', v_bill.bill_number USING ERRCODE = '22023';
  END IF;

  v_apply_amount := ROUND(COALESCE(p_amount, LEAST(v_available_credit, v_bill_outstanding)), 2);
  IF v_apply_amount <= 0 THEN
    RAISE EXCEPTION 'Application amount must be greater than zero' USING ERRCODE = '22023';
  END IF;
  IF v_apply_amount > v_available_credit + 0.01 THEN
    RAISE EXCEPTION 'Application amount (%) exceeds available credit (%)', v_apply_amount, v_available_credit USING ERRCODE = '22023';
  END IF;
  IF v_apply_amount > v_bill_outstanding + 0.01 THEN
    RAISE EXCEPTION 'Application amount (%) exceeds bill outstanding balance (%)', v_apply_amount, v_bill_outstanding USING ERRCODE = '22023';
  END IF;

  v_new_cn_applied := ROUND(COALESCE(v_cn.applied_amount, 0) + v_apply_amount, 2);
  v_new_cn_status := CASE WHEN v_new_cn_applied >= v_credit_total - 0.01 THEN 'Applied' ELSE v_cn.status END;

  v_new_bill_paid := ROUND(COALESCE(v_bill.amount_paid, 0) + v_apply_amount, 2);
  v_new_bill_status := CASE
    WHEN v_new_bill_paid >= GREATEST(0, v_bill.grand_total - COALESCE(v_bill.tds_amount, 0)) - 0.01 THEN 'Paid'
    ELSE 'Partially Paid'
  END;

  INSERT INTO public.vendor_credit_applications (
    credit_note_id, bill_id, vendor_id, applied_amount, idempotency_key, applied_by, applied_by_name
  ) VALUES (
    v_cn.id, v_bill.id, COALESCE(v_cn.vendor_id, v_bill.vendor_id), v_apply_amount,
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), v_uid, v_actor
  )
  RETURNING * INTO v_app;

  UPDATE public.credit_notes
  SET applied_amount = v_new_cn_applied,
      bill_id = COALESCE(bill_id, v_bill.id),
      source_document_number = COALESCE(source_document_number, v_bill.bill_number),
      status = v_new_cn_status,
      updated_at = now()
  WHERE id = v_cn.id;

  UPDATE public.vendor_bills
  SET amount_paid = v_new_bill_paid,
      status = v_new_bill_status,
      updated_by = v_uid,
      updated_at = now()
  WHERE id = v_bill.id;

  INSERT INTO public.financial_document_status_history (
    document_type, document_id, document_number, action_type, previous_status, new_status, reason, actor_user_id, actor_name
  ) VALUES
    ('credit_note', v_cn.id, v_cn.credit_note_number, 'apply_to_bill', v_cn.status, v_new_cn_status,
     format('Applied %s to bill %s', v_apply_amount, v_bill.bill_number), v_uid, v_actor),
    ('vendor_bill', v_bill.id, v_bill.bill_number, 'credit_applied', v_bill.status, v_new_bill_status,
     format('Vendor credit %s applied (%s)', v_cn.credit_note_number, v_apply_amount), v_uid, v_actor);

  RETURN v_app;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_vendor_credit_atomic(uuid, uuid, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_vendor_credit_atomic(uuid, uuid, numeric, text, text) TO authenticated, service_role;
