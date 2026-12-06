-- ============================================================================
-- NIDO – Atomic Purchase Order Header + Line Items Upsert RPC
-- Ensures purchase_orders and purchase_order_items are saved atomically in a
-- single database transaction while preserving existing RLS (SECURITY INVOKER).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.upsert_purchase_order_atomic(
  p_po jsonb,
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_po_id uuid;
  v_vendor_id uuid;
  v_sub_order_ids text[];
BEGIN
  IF p_po IS NULL OR COALESCE(TRIM(p_po->>'po_number'), '') = '' THEN
    RAISE EXCEPTION 'po_number is required.';
  END IF;

  IF COALESCE(TRIM(p_po->>'vendor_id'), '') = '' THEN
    RAISE EXCEPTION 'vendor_id is required.';
  END IF;

  v_vendor_id := (p_po->>'vendor_id')::uuid;

  INSERT INTO public.purchase_orders (
    po_number,
    order_id,
    order_number,
    client_id,
    vendor_id,
    vendor_name,
    vendor_contact,
    vendor_email,
    vendor_phone,
    vendor_gstin,
    vendor_address,
    vendor_address_line1,
    vendor_address_line2,
    vendor_city,
    vendor_state,
    vendor_pincode,
    sub_order_id,
    sub_order_ids,
    primary_item,
    primary_sku,
    category,
    hsn_code,
    specs,
    reference_number,
    serial_number,
    qty,
    unit_price,
    subtotal,
    sgst_pct,
    cgst_pct,
    sgst_amt,
    cgst_amt,
    grand_total,
    payment_terms,
    status,
    created_on,
    created_on_display,
    requested_delivery,
    cancel_reason,
    metadata,
    updated_by,
    updated_at
  )
  VALUES (
    p_po->>'po_number',
    NULLIF(p_po->>'order_id', '')::uuid,
    COALESCE(p_po->>'order_number', p_po->>'po_number'),
    NULLIF(p_po->>'client_id', '')::uuid,
    v_vendor_id,
    COALESCE(p_po->>'vendor_name', ''),
    NULLIF(p_po->>'vendor_contact', ''),
    NULLIF(p_po->>'vendor_email', ''),
    NULLIF(p_po->>'vendor_phone', ''),
    NULLIF(p_po->>'vendor_gstin', ''),
    NULLIF(p_po->>'vendor_address', ''),
    NULLIF(p_po->>'vendor_address_line1', ''),
    NULLIF(p_po->>'vendor_address_line2', ''),
    NULLIF(p_po->>'vendor_city', ''),
    NULLIF(p_po->>'vendor_state', ''),
    NULLIF(p_po->>'vendor_pincode', ''),
    COALESCE(p_po->>'sub_order_id', ''),
    COALESCE(p_po->'sub_order_ids', '[]'::jsonb),
    NULLIF(p_po->>'primary_item', ''),
    NULLIF(p_po->>'primary_sku', ''),
    NULLIF(p_po->>'category', ''),
    NULLIF(p_po->>'hsn_code', ''),
    COALESCE(p_po->'specs', '[]'::jsonb),
    NULLIF(p_po->>'reference_number', ''),
    NULLIF(p_po->>'serial_number', ''),
    COALESCE((p_po->>'qty')::integer, 0),
    COALESCE((p_po->>'unit_price')::numeric, 0),
    COALESCE((p_po->>'subtotal')::numeric, 0),
    COALESCE((p_po->>'sgst_pct')::numeric, 0),
    COALESCE((p_po->>'cgst_pct')::numeric, 0),
    COALESCE((p_po->>'sgst_amt')::numeric, 0),
    COALESCE((p_po->>'cgst_amt')::numeric, 0),
    COALESCE((p_po->>'grand_total')::numeric, 0),
    COALESCE(NULLIF(p_po->>'payment_terms', ''), 'Net 30'),
    COALESCE(NULLIF(p_po->>'status', ''), 'Draft'),
    COALESCE(NULLIF(p_po->>'created_on', ''), to_char(now(), 'YYYY-MM-DD')),
    COALESCE(NULLIF(p_po->>'created_on_display', ''), to_char(now(), 'DD/MM/YYYY')),
    NULLIF(p_po->>'requested_delivery', ''),
    NULLIF(p_po->>'cancel_reason', ''),
    COALESCE(p_po->'metadata', '{}'::jsonb),
    auth.uid(),
    now()
  )
  ON CONFLICT (po_number) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    order_number = EXCLUDED.order_number,
    client_id = EXCLUDED.client_id,
    vendor_id = EXCLUDED.vendor_id,
    vendor_name = EXCLUDED.vendor_name,
    vendor_contact = EXCLUDED.vendor_contact,
    vendor_email = EXCLUDED.vendor_email,
    vendor_phone = EXCLUDED.vendor_phone,
    vendor_gstin = EXCLUDED.vendor_gstin,
    vendor_address = EXCLUDED.vendor_address,
    vendor_address_line1 = EXCLUDED.vendor_address_line1,
    vendor_address_line2 = EXCLUDED.vendor_address_line2,
    vendor_city = EXCLUDED.vendor_city,
    vendor_state = EXCLUDED.vendor_state,
    vendor_pincode = EXCLUDED.vendor_pincode,
    sub_order_id = EXCLUDED.sub_order_id,
    sub_order_ids = EXCLUDED.sub_order_ids,
    primary_item = EXCLUDED.primary_item,
    primary_sku = EXCLUDED.primary_sku,
    category = EXCLUDED.category,
    hsn_code = EXCLUDED.hsn_code,
    specs = EXCLUDED.specs,
    reference_number = EXCLUDED.reference_number,
    serial_number = EXCLUDED.serial_number,
    qty = EXCLUDED.qty,
    unit_price = EXCLUDED.unit_price,
    subtotal = EXCLUDED.subtotal,
    sgst_pct = EXCLUDED.sgst_pct,
    cgst_pct = EXCLUDED.cgst_pct,
    sgst_amt = EXCLUDED.sgst_amt,
    cgst_amt = EXCLUDED.cgst_amt,
    grand_total = EXCLUDED.grand_total,
    payment_terms = EXCLUDED.payment_terms,
    status = EXCLUDED.status,
    requested_delivery = EXCLUDED.requested_delivery,
    cancel_reason = EXCLUDED.cancel_reason,
    metadata = EXCLUDED.metadata,
    updated_by = auth.uid(),
    updated_at = now()
  RETURNING id INTO v_po_id;

  IF p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' AND jsonb_array_length(p_items) > 0 THEN
    SELECT array_agg(elem->>'sub_order_id')
    INTO v_sub_order_ids
    FROM jsonb_array_elements(p_items) AS elem
    WHERE COALESCE(elem->>'sub_order_id', '') <> '';

    DELETE FROM public.purchase_order_items
    WHERE purchase_order_id = v_po_id
      AND NOT (sub_order_id = ANY(COALESCE(v_sub_order_ids, ARRAY[]::text[])));

    INSERT INTO public.purchase_order_items (
      purchase_order_id,
      sub_order_id,
      master_catalogue_item_id,
      item_name,
      sku,
      product_code,
      category,
      hsn_code,
      specs,
      reference_number,
      serial_number,
      qty,
      unit_price,
      line_subtotal,
      gst_pct,
      product_type,
      commercial_terms,
      configuration,
      configuration_price_adjustment,
      item_status,
      cancel_reason,
      cancel_source,
      provisioning_details,
      tracking
    )
    SELECT
      v_po_id,
      elem->>'sub_order_id',
      NULLIF(elem->>'master_catalogue_item_id', '')::uuid,
      COALESCE(elem->>'item_name', ''),
      NULLIF(elem->>'sku', ''),
      NULLIF(elem->>'product_code', ''),
      NULLIF(elem->>'category', ''),
      NULLIF(elem->>'hsn_code', ''),
      COALESCE(elem->'specs', '[]'::jsonb),
      NULLIF(elem->>'reference_number', ''),
      NULLIF(elem->>'serial_number', ''),
      GREATEST(1, COALESCE((elem->>'qty')::integer, 1)),
      COALESCE((elem->>'unit_price')::numeric, 0),
      COALESCE((elem->>'line_subtotal')::numeric, 0),
      COALESCE((elem->>'gst_pct')::numeric, 18),
      NULLIF(elem->>'product_type', ''),
      COALESCE(elem->'commercial_terms', '{}'::jsonb),
      COALESCE(elem->'configuration', '{}'::jsonb),
      COALESCE((elem->>'configuration_price_adjustment')::numeric, 0),
      COALESCE(NULLIF(elem->>'item_status', ''), 'Pending'),
      NULLIF(elem->>'cancel_reason', ''),
      NULLIF(elem->>'cancel_source', ''),
      elem->'provisioning_details',
      elem->'tracking'
    FROM jsonb_array_elements(p_items) AS elem
    ON CONFLICT (purchase_order_id, sub_order_id) DO UPDATE SET
      master_catalogue_item_id = EXCLUDED.master_catalogue_item_id,
      item_name = EXCLUDED.item_name,
      sku = EXCLUDED.sku,
      product_code = EXCLUDED.product_code,
      category = EXCLUDED.category,
      hsn_code = EXCLUDED.hsn_code,
      specs = EXCLUDED.specs,
      reference_number = EXCLUDED.reference_number,
      serial_number = EXCLUDED.serial_number,
      qty = EXCLUDED.qty,
      unit_price = EXCLUDED.unit_price,
      line_subtotal = EXCLUDED.line_subtotal,
      gst_pct = EXCLUDED.gst_pct,
      product_type = EXCLUDED.product_type,
      commercial_terms = EXCLUDED.commercial_terms,
      configuration = EXCLUDED.configuration,
      configuration_price_adjustment = EXCLUDED.configuration_price_adjustment,
      item_status = EXCLUDED.item_status,
      cancel_reason = EXCLUDED.cancel_reason,
      cancel_source = EXCLUDED.cancel_source,
      provisioning_details = EXCLUDED.provisioning_details,
      tracking = EXCLUDED.tracking;
  END IF;

  RETURN v_po_id;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_purchase_order_atomic(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_purchase_order_atomic(jsonb, jsonb) TO authenticated;
