-- Allow internal users with orders:view (e.g., Procurement Head) to read client_invoices
-- and client_invoice_items so order-linked Proforma Invoices and Documents stay synced
-- across all internal portals, and allow orders:edit to auto-generate Proforma Invoices
-- when marking an order item as Shipped.

DROP POLICY IF EXISTS client_invoices_select ON public.client_invoices;
CREATE POLICY client_invoices_select ON public.client_invoices
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('invoices', 'view')
        OR app.has_nido_permission('sales', 'view')
        OR app.has_nido_permission('orders', 'view')
      )
    )
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS client_invoice_items_select ON public.client_invoice_items;
CREATE POLICY client_invoice_items_select ON public.client_invoice_items
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('invoices', 'view')
        OR app.has_nido_permission('sales', 'view')
        OR app.has_nido_permission('orders', 'view')
      )
    )
    OR EXISTS (
      SELECT 1 FROM public.client_invoices ci
      WHERE ci.id = invoice_id AND ci.client_id = app.current_client_id()
    )
  );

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

  v_status := COALESCE(NULLIF(btrim(p_payload->>'status'), ''), 'Draft');

  IF NOT (
    app.has_nido_permission('sales', 'create')
    OR app.has_nido_permission('sales', 'edit')
    OR app.has_nido_permission('finance', 'create')
    OR app.has_nido_permission('finance', 'edit')
    OR (
      v_status = 'Proforma Invoice'
      AND NULLIF(btrim(p_payload->>'originating_order_number'), '') IS NOT NULL
      AND app.has_nido_permission('orders', 'edit')
    )
  ) THEN
    RAISE EXCEPTION 'Forbidden: missing sales or finance write permission' USING ERRCODE = '42501';
  END IF;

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
    NULLIF(p_payload->>'contact_person', ''),
    NULLIF(p_payload->>'client_gstin', ''),
    NULLIF(p_payload->>'client_contact', ''),
    COALESCE(
      ARRAY(SELECT jsonb_array_elements_text(p_payload->'client_contacts')),
      '{}'::text[]
    ),
    NULLIF(p_payload->>'billing_address', ''),
    NULLIF(p_payload->>'shipping_address', ''),
    NULLIF(p_payload->>'place_of_supply', ''),
    COALESCE(NULLIF(p_payload->>'invoice_date', '')::date, CURRENT_DATE),
    NULLIF(p_payload->>'due_date', '')::date,
    NULLIF(p_payload->>'originating_order_number', ''),
    NULLIF(p_payload->>'po_reference', ''),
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
      quantity, rate, discount, discount_pct, tax_percent, tax_type, line_total, metadata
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
      ),
      COALESCE(li->'metadata', '{}'::jsonb)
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
