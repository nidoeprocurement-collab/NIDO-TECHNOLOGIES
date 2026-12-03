-- ============================================================================
-- NIDO Stage 6F: Transaction-Aware TDS/TCS Withholding & Notifications RPC
-- ============================================================================
-- 1. Additive withholding & settlement columns on credit_notes & debit_notes.
--    Gross total (total_amount / gross_total) is NEVER overwritten by net
--    settlement; withholding is persisted separately with a historical snapshot.
-- 2. Server-side withholding calculation function reading only approved
--    organization_settings configuration (0% / 'none' when unconfigured).
-- 3. Updated save_credit_note_atomic & save_debit_note_atomic RPCs.
-- 4. User-scoped mark_all_notifications_read() RPC.
-- ============================================================================

ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS transaction_classification text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS withholding_type text NOT NULL DEFAULT 'none' CHECK (withholding_type IN ('none', 'tds', 'tcs')),
  ADD COLUMN IF NOT EXISTS withholding_section text NULL,
  ADD COLUMN IF NOT EXISTS withholding_rate numeric(6, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_base_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gross_total numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_settlement_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.debit_notes
  ADD COLUMN IF NOT EXISTS transaction_classification text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS withholding_type text NOT NULL DEFAULT 'none' CHECK (withholding_type IN ('none', 'tds', 'tcs')),
  ADD COLUMN IF NOT EXISTS withholding_section text NULL,
  ADD COLUMN IF NOT EXISTS withholding_rate numeric(6, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_base_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gross_total numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_settlement_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS withholding_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ----------------------------------------------------------------------------
-- 1. Authoritative Server-Side Withholding Calculation Helper
--    Reads approved rules from organization_settings.settings->'taxEngine'->'withholdingRules'
--    Never trusts frontend-supplied withholding rates or amounts.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_withholding_breakdown(
  p_taxable numeric,
  p_gst numeric,
  p_shipping numeric,
  p_adjustment numeric,
  p_classification text,
  p_requested_mode text DEFAULT NULL,
  p_section text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_gross numeric(12, 2);
  v_rules jsonb := '[]'::jsonb;
  v_rule jsonb;
  v_matched jsonb := NULL;
  v_type text := 'none';
  v_section text := NULLIF(btrim(COALESCE(p_section, '')), '');
  v_rate numeric(6, 3) := 0;
  v_base_type text := 'taxable';
  v_base numeric(12, 2) := 0;
  v_withholding numeric(12, 2) := 0;
  v_net numeric(12, 2);
  v_class text := lower(btrim(COALESCE(p_classification, 'none')));
  v_req_mode text := lower(btrim(COALESCE(p_requested_mode, '')));
BEGIN
  v_gross := GREATEST(0, ROUND(COALESCE(p_taxable, 0) + COALESCE(p_gst, 0) + COALESCE(p_shipping, 0) + COALESCE(p_adjustment, 0), 2));

  SELECT COALESCE(os.settings->'taxEngine'->'withholdingRules', '[]'::jsonb)
  INTO v_rules
  FROM public.organization_settings os
  WHERE os.scope_type = 'nido_org'
  ORDER BY os.updated_at DESC
  LIMIT 1;

  IF jsonb_typeof(v_rules) = 'array' THEN
    FOR v_rule IN SELECT * FROM jsonb_array_elements(v_rules)
    LOOP
      IF COALESCE((v_rule->>'enabled')::boolean, false) = true
         AND lower(btrim(COALESCE(v_rule->>'transactionClassification', ''))) = v_class
         AND (
           v_section IS NULL
           OR lower(btrim(COALESCE(v_rule->>'sectionCode', ''))) = lower(v_section)
         )
         AND (
           v_req_mode = ''
           OR v_req_mode = 'none'
           OR lower(btrim(COALESCE(v_rule->>'withholdingType', 'none'))) = v_req_mode
         )
      THEN
        v_matched := v_rule;
        EXIT;
      END IF;
    END LOOP;
  END IF;

  IF v_matched IS NOT NULL THEN
    v_type := lower(btrim(COALESCE(v_matched->>'withholdingType', 'none')));
    IF v_type NOT IN ('tds', 'tcs') THEN
      v_type := 'none';
    END IF;
    v_section := COALESCE(NULLIF(btrim(v_matched->>'sectionCode'), ''), v_section);
    v_rate := LEAST(100, GREATEST(0, COALESCE((v_matched->>'ratePct')::numeric, 0)));
    v_base_type := lower(btrim(COALESCE(v_matched->>'baseType', 'taxable')));
  END IF;

  IF v_type IN ('tds', 'tcs') AND v_rate > 0 THEN
    v_base := CASE
      WHEN v_base_type = 'gross' THEN v_gross
      ELSE GREATEST(0, ROUND(COALESCE(p_taxable, 0), 2))
    END;
    v_withholding := ROUND(v_base * (v_rate / 100.0), 2);
  ELSE
    v_type := 'none';
    v_rate := 0;
    v_base := 0;
    v_withholding := 0;
  END IF;

  IF v_type = 'tds' THEN
    v_net := GREATEST(0, ROUND(v_gross - v_withholding, 2));
  ELSIF v_type = 'tcs' THEN
    v_net := ROUND(v_gross + v_withholding, 2);
  ELSE
    v_net := v_gross;
  END IF;

  RETURN jsonb_build_object(
    'transaction_classification', v_class,
    'withholding_type', v_type,
    'withholding_section', v_section,
    'withholding_rate', v_rate,
    'withholding_base_type', v_base_type,
    'withholding_base_amount', v_base,
    'withholding_amount', v_withholding,
    'gross_total', v_gross,
    'net_settlement_amount', v_net
  );
END;
$$;

REVOKE ALL ON FUNCTION public.compute_withholding_breakdown(numeric, numeric, numeric, numeric, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_withholding_breakdown(numeric, numeric, numeric, numeric, text, text, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Update save_credit_note_atomic & save_debit_note_atomic to persist
--    authoritative server-side withholding & settlement snapshots
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_credit_note_atomic(p_payload jsonb)
RETURNS public.credit_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cn_number text;
  v_party_type text;
  v_status text;
  v_shipping numeric(12, 2);
  v_adjustment numeric(12, 2);
  v_taxable numeric(12, 2) := 0;
  v_gst numeric(12, 2) := 0;
  v_discount_sum numeric(12, 2) := 0;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_rate numeric(12, 2);
  v_disc numeric(12, 2);
  v_gst_rate numeric(5, 2);
  v_line_taxable numeric(12, 2);
  v_class text;
  v_wh jsonb;
  v_saved public.credit_notes%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    app.has_nido_permission('finance', 'create')
    OR app.has_nido_permission('finance', 'edit')
    OR app.has_nido_permission('sales', 'create')
    OR app.has_nido_permission('purchases', 'create')
  ) THEN
    RAISE EXCEPTION 'Forbidden: missing finance/sales/purchases write permission' USING ERRCODE = '42501';
  END IF;

  v_party_type := lower(btrim(COALESCE(p_payload->>'party_type', 'client')));
  IF v_party_type NOT IN ('client', 'vendor') THEN
    RAISE EXCEPTION 'Invalid party_type: %', v_party_type USING ERRCODE = '22023';
  END IF;

  v_status := COALESCE(NULLIF(btrim(p_payload->>'status'), ''), 'Draft');
  v_cn_number := NULLIF(btrim(p_payload->>'credit_note_number'), '');
  IF v_cn_number IS NULL THEN
    v_cn_number := public.allocate_document_number('CN', NULL);
  END IF;

  v_shipping := GREATEST(0, COALESCE((p_payload->>'shipping_charges')::numeric, 0));
  v_adjustment := COALESCE((p_payload->>'adjustment')::numeric, 0);

  IF jsonb_typeof(p_payload->'items') = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'items')
    LOOP
      v_qty := GREATEST(0.001, COALESCE((v_item->>'quantity')::numeric, 1));
      v_rate := GREATEST(0, COALESCE((v_item->>'unit_price')::numeric, 0));
      v_disc := GREATEST(0, COALESCE((v_item->>'discount')::numeric, 0));
      v_gst_rate := LEAST(100, GREATEST(0, COALESCE((v_item->>'gst_rate')::numeric, 0)));
      v_line_taxable := GREATEST(0, ROUND(v_qty * v_rate - v_disc, 2));
      v_discount_sum := v_discount_sum + v_disc;
      v_taxable := v_taxable + v_line_taxable;
      v_gst := v_gst + ROUND(v_line_taxable * (v_gst_rate / 100.0), 2);
    END LOOP;
  END IF;

  v_class := COALESCE(
    NULLIF(btrim(p_payload->>'transaction_classification'), ''),
    CASE WHEN v_party_type = 'vendor' THEN 'vendor_credit_note' ELSE 'client_credit_note' END
  );

  v_wh := public.compute_withholding_breakdown(
    v_taxable,
    v_gst,
    v_shipping,
    v_adjustment,
    v_class,
    p_payload->>'tax_mode',
    p_payload->>'withholding_section'
  );

  INSERT INTO public.credit_notes (
    credit_note_number, party_type, client_id, vendor_id, party_name,
    invoice_id, bill_id, source_document_number, note_date, reason,
    taxable_value, gst_amount, total_amount, discount_amount,
    shipping_charges, adjustment, tax_mode, tds_tcs_amount,
    transaction_classification, withholding_type, withholding_section,
    withholding_rate, withholding_base_amount, withholding_amount,
    gross_total, net_settlement_amount, withholding_snapshot,
    status, remarks, attachments, created_by
  ) VALUES (
    v_cn_number, v_party_type,
    NULLIF(p_payload->>'client_id', '')::uuid,
    NULLIF(p_payload->>'vendor_id', '')::uuid,
    COALESCE(NULLIF(btrim(p_payload->>'party_name'), ''), 'Party'),
    NULLIF(p_payload->>'invoice_id', '')::uuid,
    NULLIF(p_payload->>'bill_id', '')::uuid,
    NULLIF(p_payload->>'source_document_number', ''),
    COALESCE(NULLIF(p_payload->>'note_date', '')::date, CURRENT_DATE),
    COALESCE(NULLIF(btrim(p_payload->>'reason'), ''), 'Others'),
    v_taxable, v_gst, (v_wh->>'gross_total')::numeric, v_discount_sum,
    v_shipping, v_adjustment,
    CASE WHEN (v_wh->>'withholding_type') IN ('tds', 'tcs') THEN (v_wh->>'withholding_type') ELSE NULL END,
    (v_wh->>'withholding_amount')::numeric,
    v_wh->>'transaction_classification',
    v_wh->>'withholding_type',
    NULLIF(v_wh->>'withholding_section', ''),
    (v_wh->>'withholding_rate')::numeric,
    (v_wh->>'withholding_base_amount')::numeric,
    (v_wh->>'withholding_amount')::numeric,
    (v_wh->>'gross_total')::numeric,
    (v_wh->>'net_settlement_amount')::numeric,
    v_wh,
    v_status,
    NULLIF(p_payload->>'remarks', ''),
    COALESCE(p_payload->'attachments', '[]'::jsonb),
    v_uid
  )
  ON CONFLICT (credit_note_number) DO UPDATE SET
    party_type = EXCLUDED.party_type,
    client_id = EXCLUDED.client_id,
    vendor_id = EXCLUDED.vendor_id,
    party_name = EXCLUDED.party_name,
    invoice_id = EXCLUDED.invoice_id,
    bill_id = EXCLUDED.bill_id,
    source_document_number = EXCLUDED.source_document_number,
    note_date = EXCLUDED.note_date,
    reason = EXCLUDED.reason,
    taxable_value = EXCLUDED.taxable_value,
    gst_amount = EXCLUDED.gst_amount,
    total_amount = EXCLUDED.total_amount,
    discount_amount = EXCLUDED.discount_amount,
    shipping_charges = EXCLUDED.shipping_charges,
    adjustment = EXCLUDED.adjustment,
    tax_mode = EXCLUDED.tax_mode,
    tds_tcs_amount = EXCLUDED.tds_tcs_amount,
    transaction_classification = EXCLUDED.transaction_classification,
    withholding_type = EXCLUDED.withholding_type,
    withholding_section = EXCLUDED.withholding_section,
    withholding_rate = EXCLUDED.withholding_rate,
    withholding_base_amount = EXCLUDED.withholding_base_amount,
    withholding_amount = EXCLUDED.withholding_amount,
    gross_total = EXCLUDED.gross_total,
    net_settlement_amount = EXCLUDED.net_settlement_amount,
    withholding_snapshot = EXCLUDED.withholding_snapshot,
    status = EXCLUDED.status,
    remarks = EXCLUDED.remarks,
    attachments = EXCLUDED.attachments,
    updated_at = now()
  RETURNING * INTO v_saved;

  DELETE FROM public.credit_note_items WHERE credit_note_id = v_saved.id;
  IF jsonb_typeof(p_payload->'items') = 'array' THEN
    INSERT INTO public.credit_note_items (
      credit_note_id, description, hsn_sac, quantity, unit_price, discount,
      taxable_value, gst_rate, gst_amount, line_total
    )
    SELECT
      v_saved.id,
      COALESCE(NULLIF(btrim(it->>'description'), ''), 'Item'),
      NULLIF(it->>'hsn_sac', ''),
      GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)),
      GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)),
      GREATEST(0, COALESCE((it->>'discount')::numeric, 0)),
      GREATEST(0, ROUND(GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)) - GREATEST(0, COALESCE((it->>'discount')::numeric, 0)), 2)),
      LEAST(100, GREATEST(0, COALESCE((it->>'gst_rate')::numeric, 0))),
      ROUND(GREATEST(0, ROUND(GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)) - GREATEST(0, COALESCE((it->>'discount')::numeric, 0)), 2)) * (LEAST(100, GREATEST(0, COALESCE((it->>'gst_rate')::numeric, 0))) / 100.0), 2),
      ROUND(GREATEST(0, ROUND(GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)) - GREATEST(0, COALESCE((it->>'discount')::numeric, 0)), 2)) * (1 + LEAST(100, GREATEST(0, COALESCE((it->>'gst_rate')::numeric, 0))) / 100.0), 2)
    FROM jsonb_array_elements(p_payload->'items') AS it;
  END IF;

  INSERT INTO public.financial_document_status_history (
    document_type, document_id, document_number, action_type, previous_status, new_status, actor_user_id, actor_name
  ) VALUES (
    'credit_note', v_saved.id, v_saved.credit_note_number, 'save', NULL, v_saved.status, v_uid,
    COALESCE(NULLIF(btrim(p_payload->>'actor_name'), ''), 'NIDO Staff')
  );

  RETURN v_saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_debit_note_atomic(p_payload jsonb)
RETURNS public.debit_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_dn_number text;
  v_party_type text;
  v_status text;
  v_shipping numeric(12, 2);
  v_adjustment numeric(12, 2);
  v_taxable numeric(12, 2) := 0;
  v_gst numeric(12, 2) := 0;
  v_discount_sum numeric(12, 2) := 0;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_rate numeric(12, 2);
  v_disc numeric(12, 2);
  v_gst_rate numeric(5, 2);
  v_line_taxable numeric(12, 2);
  v_class text;
  v_wh jsonb;
  v_saved public.debit_notes%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    app.has_nido_permission('finance', 'create')
    OR app.has_nido_permission('finance', 'edit')
    OR app.has_nido_permission('sales', 'create')
    OR app.has_nido_permission('purchases', 'create')
  ) THEN
    RAISE EXCEPTION 'Forbidden: missing finance/sales/purchases write permission' USING ERRCODE = '42501';
  END IF;

  v_party_type := lower(btrim(COALESCE(p_payload->>'party_type', 'client')));
  IF v_party_type NOT IN ('client', 'vendor') THEN
    RAISE EXCEPTION 'Invalid party_type: %', v_party_type USING ERRCODE = '22023';
  END IF;

  v_status := COALESCE(NULLIF(btrim(p_payload->>'status'), ''), 'Draft');
  v_dn_number := NULLIF(btrim(p_payload->>'debit_note_number'), '');
  IF v_dn_number IS NULL THEN
    v_dn_number := public.allocate_document_number('DN', NULL);
  END IF;

  v_shipping := GREATEST(0, COALESCE((p_payload->>'shipping_charges')::numeric, 0));
  v_adjustment := COALESCE((p_payload->>'adjustment')::numeric, 0);

  IF jsonb_typeof(p_payload->'items') = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'items')
    LOOP
      v_qty := GREATEST(0.001, COALESCE((v_item->>'quantity')::numeric, 1));
      v_rate := GREATEST(0, COALESCE((v_item->>'unit_price')::numeric, 0));
      v_disc := GREATEST(0, COALESCE((v_item->>'discount')::numeric, 0));
      v_gst_rate := LEAST(100, GREATEST(0, COALESCE((v_item->>'gst_rate')::numeric, 0)));
      v_line_taxable := GREATEST(0, ROUND(v_qty * v_rate - v_disc, 2));
      v_discount_sum := v_discount_sum + v_disc;
      v_taxable := v_taxable + v_line_taxable;
      v_gst := v_gst + ROUND(v_line_taxable * (v_gst_rate / 100.0), 2);
    END LOOP;
  END IF;

  v_class := COALESCE(
    NULLIF(btrim(p_payload->>'transaction_classification'), ''),
    CASE WHEN v_party_type = 'vendor' THEN 'vendor_debit_note' ELSE 'client_debit_note' END
  );

  v_wh := public.compute_withholding_breakdown(
    v_taxable,
    v_gst,
    v_shipping,
    v_adjustment,
    v_class,
    p_payload->>'tax_mode',
    p_payload->>'withholding_section'
  );

  INSERT INTO public.debit_notes (
    debit_note_number, party_type, client_id, vendor_id, party_name,
    invoice_id, bill_id, source_document_number, note_date, reason,
    taxable_value, gst_amount, total_amount, discount_amount,
    shipping_charges, adjustment, tax_mode, tds_tcs_amount,
    transaction_classification, withholding_type, withholding_section,
    withholding_rate, withholding_base_amount, withholding_amount,
    gross_total, net_settlement_amount, withholding_snapshot,
    status, remarks, attachments, created_by
  ) VALUES (
    v_dn_number, v_party_type,
    NULLIF(p_payload->>'client_id', '')::uuid,
    NULLIF(p_payload->>'vendor_id', '')::uuid,
    COALESCE(NULLIF(btrim(p_payload->>'party_name'), ''), 'Party'),
    NULLIF(p_payload->>'invoice_id', '')::uuid,
    NULLIF(p_payload->>'bill_id', '')::uuid,
    NULLIF(p_payload->>'source_document_number', ''),
    COALESCE(NULLIF(p_payload->>'note_date', '')::date, CURRENT_DATE),
    COALESCE(NULLIF(btrim(p_payload->>'reason'), ''), 'Others'),
    v_taxable, v_gst, (v_wh->>'gross_total')::numeric, v_discount_sum,
    v_shipping, v_adjustment,
    CASE WHEN (v_wh->>'withholding_type') IN ('tds', 'tcs') THEN (v_wh->>'withholding_type') ELSE NULL END,
    (v_wh->>'withholding_amount')::numeric,
    v_wh->>'transaction_classification',
    v_wh->>'withholding_type',
    NULLIF(v_wh->>'withholding_section', ''),
    (v_wh->>'withholding_rate')::numeric,
    (v_wh->>'withholding_base_amount')::numeric,
    (v_wh->>'withholding_amount')::numeric,
    (v_wh->>'gross_total')::numeric,
    (v_wh->>'net_settlement_amount')::numeric,
    v_wh,
    v_status,
    NULLIF(p_payload->>'remarks', ''),
    COALESCE(p_payload->'attachments', '[]'::jsonb),
    v_uid
  )
  ON CONFLICT (debit_note_number) DO UPDATE SET
    party_type = EXCLUDED.party_type,
    client_id = EXCLUDED.client_id,
    vendor_id = EXCLUDED.vendor_id,
    party_name = EXCLUDED.party_name,
    invoice_id = EXCLUDED.invoice_id,
    bill_id = EXCLUDED.bill_id,
    source_document_number = EXCLUDED.source_document_number,
    note_date = EXCLUDED.note_date,
    reason = EXCLUDED.reason,
    taxable_value = EXCLUDED.taxable_value,
    gst_amount = EXCLUDED.gst_amount,
    total_amount = EXCLUDED.total_amount,
    discount_amount = EXCLUDED.discount_amount,
    shipping_charges = EXCLUDED.shipping_charges,
    adjustment = EXCLUDED.adjustment,
    tax_mode = EXCLUDED.tax_mode,
    tds_tcs_amount = EXCLUDED.tds_tcs_amount,
    transaction_classification = EXCLUDED.transaction_classification,
    withholding_type = EXCLUDED.withholding_type,
    withholding_section = EXCLUDED.withholding_section,
    withholding_rate = EXCLUDED.withholding_rate,
    withholding_base_amount = EXCLUDED.withholding_base_amount,
    withholding_amount = EXCLUDED.withholding_amount,
    gross_total = EXCLUDED.gross_total,
    net_settlement_amount = EXCLUDED.net_settlement_amount,
    withholding_snapshot = EXCLUDED.withholding_snapshot,
    status = EXCLUDED.status,
    remarks = EXCLUDED.remarks,
    attachments = EXCLUDED.attachments,
    updated_at = now()
  RETURNING * INTO v_saved;

  DELETE FROM public.debit_note_items WHERE debit_note_id = v_saved.id;
  IF jsonb_typeof(p_payload->'items') = 'array' THEN
    INSERT INTO public.debit_note_items (
      debit_note_id, description, hsn_sac, quantity, unit_price, discount,
      taxable_value, gst_rate, gst_amount, line_total
    )
    SELECT
      v_saved.id,
      COALESCE(NULLIF(btrim(it->>'description'), ''), 'Item'),
      NULLIF(it->>'hsn_sac', ''),
      GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)),
      GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)),
      GREATEST(0, COALESCE((it->>'discount')::numeric, 0)),
      GREATEST(0, ROUND(GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)) - GREATEST(0, COALESCE((it->>'discount')::numeric, 0)), 2)),
      LEAST(100, GREATEST(0, COALESCE((it->>'gst_rate')::numeric, 0))),
      ROUND(GREATEST(0, ROUND(GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)) - GREATEST(0, COALESCE((it->>'discount')::numeric, 0)), 2)) * (LEAST(100, GREATEST(0, COALESCE((it->>'gst_rate')::numeric, 0))) / 100.0), 2),
      ROUND(GREATEST(0, ROUND(GREATEST(0.001, COALESCE((it->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((it->>'unit_price')::numeric, 0)) - GREATEST(0, COALESCE((it->>'discount')::numeric, 0)), 2)) * (1 + LEAST(100, GREATEST(0, COALESCE((it->>'gst_rate')::numeric, 0))) / 100.0), 2)
    FROM jsonb_array_elements(p_payload->'items') AS it;
  END IF;

  INSERT INTO public.financial_document_status_history (
    document_type, document_id, document_number, action_type, previous_status, new_status, actor_user_id, actor_name
  ) VALUES (
    'debit_note', v_saved.id, v_saved.debit_note_number, 'save', NULL, v_saved.status, v_uid,
    COALESCE(NULLIF(btrim(p_payload->>'actor_name'), ''), 'NIDO Staff')
  );

  RETURN v_saved;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. User-Scoped Mark-All-Notifications-Read RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.notifications
  SET is_read = true,
      read_at = now()
  WHERE recipient_user_id = v_uid
    AND is_read = false;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated, service_role;
