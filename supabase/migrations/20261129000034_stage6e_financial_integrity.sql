-- ============================================================================
-- NIDO Stage 6E: Financial Integrity, Additive Columns & Server-Side RPCs
-- ============================================================================
-- 1. Additive columns on credit_notes / debit_notes (+ item discount) for
--    shipping_charges, adjustment, tax_mode ('tds' | 'tcs'), tds_tcs_amount.
-- 2. Atomic, RBAC-gated, server-calculated RPCs:
--    - public.save_client_invoice_atomic(jsonb)
--    - public.save_sales_quote_atomic(jsonb)
--    - public.save_credit_note_atomic(jsonb)
--    - public.save_debit_note_atomic(jsonb)
--    All totals, discounts, and GST are computed server-side from line items.
-- ============================================================================

ALTER TABLE public.credit_notes
  ADD COLUMN IF NOT EXISTS discount_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_charges numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS adjustment numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_mode text NULL CHECK (tax_mode IS NULL OR tax_mode IN ('tds', 'tcs')),
  ADD COLUMN IF NOT EXISTS tds_tcs_amount numeric(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.credit_note_items
  ADD COLUMN IF NOT EXISTS discount numeric(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.debit_notes
  ADD COLUMN IF NOT EXISTS discount_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_charges numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS adjustment numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_mode text NULL CHECK (tax_mode IS NULL OR tax_mode IN ('tds', 'tcs')),
  ADD COLUMN IF NOT EXISTS tds_tcs_amount numeric(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.debit_note_items
  ADD COLUMN IF NOT EXISTS discount numeric(12, 2) NOT NULL DEFAULT 0;

-- ----------------------------------------------------------------------------
-- 1. Server-Calculated Atomic Client Invoice Save RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_client_invoice_atomic(p_payload jsonb)
RETURNS public.client_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_inv_number text;
  v_status text;
  v_shipping numeric(12, 2);
  v_platform_fee numeric(12, 2);
  v_adjustment numeric(12, 2);
  v_gross numeric(12, 2) := 0;
  v_discount_total numeric(12, 2) := 0;
  v_subtotal numeric(12, 2) := 0;
  v_tax_total numeric(12, 2) := 0;
  v_grand_total numeric(12, 2) := 0;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_rate numeric(12, 2);
  v_disc numeric(12, 2);
  v_tax_pct numeric(5, 2);
  v_line_gross numeric(12, 2);
  v_line_taxable numeric(12, 2);
  v_line_tax numeric(12, 2);
  v_saved public.client_invoices%ROWTYPE;
  v_prev_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    app.has_nido_permission('sales', 'create')
    OR app.has_nido_permission('sales', 'edit')
    OR app.has_nido_permission('finance', 'create')
    OR app.has_nido_permission('finance', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: missing sales or finance write permission' USING ERRCODE = '42501';
  END IF;

  v_status := COALESCE(NULLIF(btrim(p_payload->>'status'), ''), 'Draft');
  v_inv_number := NULLIF(btrim(p_payload->>'invoice_number'), '');
  IF v_inv_number IS NULL THEN
    v_inv_number := public.allocate_document_number(
      CASE WHEN v_status = 'Proforma Invoice' THEN 'PRO_INV' ELSE 'INV' END,
      NULL
    );
  END IF;

  v_shipping := GREATEST(0, COALESCE((p_payload->>'shipping_charges')::numeric, 0));
  v_platform_fee := GREATEST(0, COALESCE((p_payload->>'platform_fee')::numeric, 0));
  v_adjustment := COALESCE((p_payload->>'adjustment')::numeric, 0);

  IF jsonb_typeof(p_payload->'line_items') = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'line_items')
    LOOP
      v_qty := GREATEST(0, COALESCE((v_item->>'quantity')::numeric, 0));
      v_rate := GREATEST(0, COALESCE((v_item->>'rate')::numeric, 0));
      v_disc := GREATEST(0, COALESCE((v_item->>'discount')::numeric, 0));
      v_tax_pct := LEAST(100, GREATEST(0, COALESCE((v_item->>'tax_percent')::numeric, 0)));
      v_line_gross := ROUND(v_qty * v_rate, 2);
      v_line_taxable := GREATEST(0, ROUND(v_line_gross - v_disc, 2));
      v_line_tax := ROUND(v_line_taxable * (v_tax_pct / 100.0), 2);

      v_gross := v_gross + v_line_gross;
      v_discount_total := v_discount_total + LEAST(v_line_gross, v_disc);
      v_subtotal := v_subtotal + v_line_taxable;
      v_tax_total := v_tax_total + v_line_tax;
    END LOOP;
  END IF;

  v_grand_total := GREATEST(0, ROUND(v_subtotal + v_tax_total + v_shipping + v_platform_fee + v_adjustment, 2));

  SELECT status INTO v_prev_status FROM public.client_invoices WHERE invoice_number = v_inv_number;

  INSERT INTO public.client_invoices (
    invoice_number, source_proforma_id, client_id, client_name, contact_person,
    client_gstin, client_contact, client_contacts, billing_address, shipping_address,
    place_of_supply, invoice_date, due_date, originating_order_number, po_reference,
    gross_subtotal, total_discount, subtotal, total_tax,
    shipping_charges, platform_fee, adjustment, grand_total,
    terms_conditions, bank_snapshot, notes, status, archived, sent_at,
    created_by, updated_by
  ) VALUES (
    v_inv_number,
    NULLIF(p_payload->>'source_proforma_id', '')::uuid,
    NULLIF(p_payload->>'client_id', '')::uuid,
    COALESCE(NULLIF(btrim(p_payload->>'client_name'), ''), 'Client'),
    NULLIF(btrim(p_payload->>'contact_person'), ''),
    NULLIF(btrim(p_payload->>'client_gstin'), ''),
    NULLIF(btrim(p_payload->>'client_contact'), ''),
    COALESCE(p_payload->'client_contacts', '[]'::jsonb),
    NULLIF(p_payload->>'billing_address', ''),
    NULLIF(p_payload->>'shipping_address', ''),
    NULLIF(btrim(p_payload->>'place_of_supply'), ''),
    COALESCE(NULLIF(p_payload->>'invoice_date', '')::date, CURRENT_DATE),
    NULLIF(p_payload->>'due_date', '')::date,
    NULLIF(btrim(p_payload->>'originating_order_number'), ''),
    NULLIF(btrim(p_payload->>'po_reference'), ''),
    v_gross, v_discount_total, v_subtotal, v_tax_total,
    v_shipping, v_platform_fee, v_adjustment, v_grand_total,
    NULLIF(p_payload->>'terms_conditions', ''),
    COALESCE(p_payload->'bank_snapshot', '{}'::jsonb),
    NULLIF(p_payload->>'notes', ''),
    v_status,
    COALESCE((p_payload->>'archived')::boolean, false),
    NULLIF(p_payload->>'sent_at', '')::timestamptz,
    v_uid, v_uid
  )
  ON CONFLICT (invoice_number) DO UPDATE SET
    source_proforma_id = EXCLUDED.source_proforma_id,
    client_id = EXCLUDED.client_id,
    client_name = EXCLUDED.client_name,
    contact_person = EXCLUDED.contact_person,
    client_gstin = EXCLUDED.client_gstin,
    client_contact = EXCLUDED.client_contact,
    client_contacts = EXCLUDED.client_contacts,
    billing_address = EXCLUDED.billing_address,
    shipping_address = EXCLUDED.shipping_address,
    place_of_supply = EXCLUDED.place_of_supply,
    invoice_date = EXCLUDED.invoice_date,
    due_date = EXCLUDED.due_date,
    originating_order_number = EXCLUDED.originating_order_number,
    po_reference = EXCLUDED.po_reference,
    gross_subtotal = EXCLUDED.gross_subtotal,
    total_discount = EXCLUDED.total_discount,
    subtotal = EXCLUDED.subtotal,
    total_tax = EXCLUDED.total_tax,
    shipping_charges = EXCLUDED.shipping_charges,
    platform_fee = EXCLUDED.platform_fee,
    adjustment = EXCLUDED.adjustment,
    grand_total = EXCLUDED.grand_total,
    terms_conditions = EXCLUDED.terms_conditions,
    bank_snapshot = EXCLUDED.bank_snapshot,
    notes = EXCLUDED.notes,
    status = EXCLUDED.status,
    archived = EXCLUDED.archived,
    sent_at = EXCLUDED.sent_at,
    updated_by = v_uid,
    updated_at = now()
  RETURNING * INTO v_saved;

  DELETE FROM public.client_invoice_items WHERE invoice_id = v_saved.id;
  IF jsonb_typeof(p_payload->'line_items') = 'array' THEN
    INSERT INTO public.client_invoice_items (
      invoice_id, sub_order_id, description, item_details, hsn_sac,
      quantity, rate, discount, discount_pct, tax_percent, tax_type, line_total
    )
    SELECT
      v_saved.id,
      NULLIF(li->>'sub_order_id', ''),
      COALESCE(NULLIF(btrim(li->>'description'), ''), 'Item'),
      NULLIF(li->>'item_details', ''),
      NULLIF(li->>'hsn_sac', ''),
      GREATEST(0.001, COALESCE((li->>'quantity')::numeric, 1)),
      GREATEST(0, COALESCE((li->>'rate')::numeric, 0)),
      GREATEST(0, COALESCE((li->>'discount')::numeric, 0)),
      GREATEST(0, COALESCE((li->>'discount_pct')::numeric, 0)),
      LEAST(100, GREATEST(0, COALESCE((li->>'tax_percent')::numeric, 0))),
      NULLIF(li->>'tax_type', ''),
      ROUND(
        GREATEST(0, GREATEST(0.001, COALESCE((li->>'quantity')::numeric, 1)) * GREATEST(0, COALESCE((li->>'rate')::numeric, 0)) - GREATEST(0, COALESCE((li->>'discount')::numeric, 0)))
        * (1 + LEAST(100, GREATEST(0, COALESCE((li->>'tax_percent')::numeric, 0))) / 100.0),
        2
      )
    FROM jsonb_array_elements(p_payload->'line_items') AS li;
  END IF;

  INSERT INTO public.financial_document_status_history (
    document_type, document_id, document_number, action_type, previous_status, new_status, actor_user_id, actor_name
  ) VALUES (
    'client_invoice', v_saved.id, v_saved.invoice_number,
    CASE WHEN v_prev_status IS NULL THEN 'create' ELSE 'update' END,
    v_prev_status, v_saved.status, v_uid, COALESCE(NULLIF(btrim(p_payload->>'actor_name'), ''), 'NIDO Staff')
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.save_client_invoice_atomic(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_client_invoice_atomic(jsonb) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Server-Calculated Atomic Sales Quote Save RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_sales_quote_atomic(p_payload jsonb)
RETURNS public.sales_quotes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_quote_id uuid;
  v_quote_number text;
  v_shipping numeric(12, 2);
  v_shipping_gst boolean;
  v_adjustment numeric(12, 2);
  v_subtotal numeric(12, 2) := 0;
  v_tax_total numeric(12, 2) := 0;
  v_grand_total numeric(12, 2) := 0;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_rate numeric(12, 2);
  v_disc numeric(12, 2);
  v_tax_pct numeric(5, 2);
  v_line_taxable numeric(12, 2);
  v_saved public.sales_quotes%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NOT (app.has_nido_permission('sales', 'create') OR app.has_nido_permission('sales', 'edit')) THEN
    RAISE EXCEPTION 'Forbidden: missing sales write permission' USING ERRCODE = '42501';
  END IF;

  v_quote_id := COALESCE(NULLIF(p_payload->>'id', '')::uuid, gen_random_uuid());
  v_quote_number := NULLIF(btrim(p_payload->>'quote_number'), '');
  IF v_quote_number IS NULL THEN
    v_quote_number := public.allocate_document_number('QT', NULL);
  END IF;

  v_shipping := GREATEST(0, COALESCE((p_payload->>'shipping_charges')::numeric, 0));
  v_shipping_gst := COALESCE((p_payload->>'shipping_gst_included')::boolean, false);
  v_adjustment := COALESCE((p_payload->>'adjustment')::numeric, 0);

  IF jsonb_typeof(p_payload->'line_items') = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payload->'line_items')
    LOOP
      v_qty := GREATEST(0, COALESCE((v_item->>'qty')::numeric, COALESCE((v_item->>'quantity')::numeric, 0)));
      v_rate := GREATEST(0, COALESCE((v_item->>'rate')::numeric, 0));
      v_disc := GREATEST(0, COALESCE((v_item->>'discount')::numeric, 0));
      v_tax_pct := LEAST(100, GREATEST(0, COALESCE((v_item->>'taxPercent')::numeric, COALESCE((v_item->>'tax_percent')::numeric, 0))));
      v_line_taxable := GREATEST(0, ROUND(v_qty * v_rate - v_disc, 2));
      v_subtotal := v_subtotal + v_line_taxable;
      v_tax_total := v_tax_total + ROUND(v_line_taxable * (v_tax_pct / 100.0), 2);
    END LOOP;
  END IF;

  IF v_shipping_gst AND v_shipping > 0 THEN
    v_tax_total := v_tax_total + ROUND(v_shipping * 0.18, 2);
  END IF;

  v_grand_total := GREATEST(0, ROUND(v_subtotal + v_tax_total + v_shipping + v_adjustment, 2));

  INSERT INTO public.sales_quotes (
    id, quote_number, client_id, client_name, quote_date, valid_till,
    contact_person, billing_address, shipping_address, emails, line_items,
    gst_slabs, subtotal, total_tax, adjustment, shipping_charges,
    shipping_gst_included, grand_total, terms_conditions, customer_notes,
    supporting_docs, status, client_gstin, place_of_supply, archived, archived_at
  ) VALUES (
    v_quote_id,
    v_quote_number,
    NULLIF(p_payload->>'client_id', '')::uuid,
    COALESCE(NULLIF(btrim(p_payload->>'client_name'), ''), 'Client'),
    COALESCE(NULLIF(p_payload->>'quote_date', '')::date, CURRENT_DATE),
    NULLIF(p_payload->>'valid_till', '')::date,
    COALESCE(p_payload->>'contact_person', ''),
    COALESCE(p_payload->>'billing_address', ''),
    COALESCE(p_payload->>'shipping_address', ''),
    COALESCE(p_payload->'emails', '[]'::jsonb),
    COALESCE(p_payload->'line_items', '[]'::jsonb),
    COALESCE(p_payload->'gst_slabs', '[]'::jsonb),
    v_subtotal, v_tax_total, v_adjustment, v_shipping,
    (p_payload->>'shipping_gst_included')::boolean,
    v_grand_total,
    COALESCE(p_payload->>'terms_conditions', ''),
    COALESCE(p_payload->>'customer_notes', ''),
    COALESCE(p_payload->'supporting_docs', '[]'::jsonb),
    COALESCE(NULLIF(btrim(p_payload->>'status'), ''), 'Draft'),
    NULLIF(p_payload->>'client_gstin', ''),
    NULLIF(p_payload->>'place_of_supply', ''),
    COALESCE((p_payload->>'archived')::boolean, false),
    NULLIF(p_payload->>'archived_at', '')::timestamptz
  )
  ON CONFLICT (id) DO UPDATE SET
    quote_number = EXCLUDED.quote_number,
    client_id = EXCLUDED.client_id,
    client_name = EXCLUDED.client_name,
    quote_date = EXCLUDED.quote_date,
    valid_till = EXCLUDED.valid_till,
    contact_person = EXCLUDED.contact_person,
    billing_address = EXCLUDED.billing_address,
    shipping_address = EXCLUDED.shipping_address,
    emails = EXCLUDED.emails,
    line_items = EXCLUDED.line_items,
    gst_slabs = EXCLUDED.gst_slabs,
    subtotal = EXCLUDED.subtotal,
    total_tax = EXCLUDED.total_tax,
    adjustment = EXCLUDED.adjustment,
    shipping_charges = EXCLUDED.shipping_charges,
    shipping_gst_included = EXCLUDED.shipping_gst_included,
    grand_total = EXCLUDED.grand_total,
    terms_conditions = EXCLUDED.terms_conditions,
    customer_notes = EXCLUDED.customer_notes,
    supporting_docs = EXCLUDED.supporting_docs,
    status = EXCLUDED.status,
    client_gstin = EXCLUDED.client_gstin,
    place_of_supply = EXCLUDED.place_of_supply,
    archived = EXCLUDED.archived,
    archived_at = EXCLUDED.archived_at,
    updated_at = now()
  RETURNING * INTO v_saved;

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.save_sales_quote_atomic(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_sales_quote_atomic(jsonb) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Server-Calculated Atomic Credit Note & Debit Note Save RPCs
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
  v_total numeric(12, 2) := 0;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_rate numeric(12, 2);
  v_disc numeric(12, 2);
  v_gst_rate numeric(5, 2);
  v_line_taxable numeric(12, 2);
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

  v_total := GREATEST(0, ROUND(v_taxable + v_gst + v_shipping + v_adjustment, 2));

  INSERT INTO public.credit_notes (
    credit_note_number, party_type, client_id, vendor_id, party_name,
    invoice_id, bill_id, source_document_number, note_date, reason,
    taxable_value, gst_amount, total_amount, discount_amount,
    shipping_charges, adjustment, tax_mode, tds_tcs_amount,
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
    v_taxable, v_gst, v_total, v_discount_sum,
    v_shipping, v_adjustment,
    NULLIF(p_payload->>'tax_mode', ''),
    GREATEST(0, COALESCE((p_payload->>'tds_tcs_amount')::numeric, 0)),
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

REVOKE ALL ON FUNCTION public.save_credit_note_atomic(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_credit_note_atomic(jsonb) TO authenticated, service_role;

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
  v_total numeric(12, 2) := 0;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_rate numeric(12, 2);
  v_disc numeric(12, 2);
  v_gst_rate numeric(5, 2);
  v_line_taxable numeric(12, 2);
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

  v_total := GREATEST(0, ROUND(v_taxable + v_gst + v_shipping + v_adjustment, 2));

  INSERT INTO public.debit_notes (
    debit_note_number, party_type, client_id, vendor_id, party_name,
    invoice_id, bill_id, source_document_number, note_date, reason,
    taxable_value, gst_amount, total_amount, discount_amount,
    shipping_charges, adjustment, tax_mode, tds_tcs_amount,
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
    v_taxable, v_gst, v_total, v_discount_sum,
    v_shipping, v_adjustment,
    NULLIF(p_payload->>'tax_mode', ''),
    GREATEST(0, COALESCE((p_payload->>'tds_tcs_amount')::numeric, 0)),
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

REVOKE ALL ON FUNCTION public.save_debit_note_atomic(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_debit_note_atomic(jsonb) TO authenticated, service_role;
