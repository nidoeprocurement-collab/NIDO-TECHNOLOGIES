-- Migration 20261209000076:
-- Group Draft POs by vendor within the same order when procurement_order_items
-- are inserted row-by-row (e.g., 3 products across 2 vendors -> 2 Draft POs, not 3).

CREATE OR REPLACE FUNCTION public._internal_create_draft_pos_for_order(
  p_order_id uuid,
  p_payment_terms text DEFAULT 'Net 30',
  p_actor_uid uuid DEFAULT NULL
)
RETURNS SETOF public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.procurement_orders%ROWTYPE;
  v_vendor RECORD;
  v_po public.purchase_orders%ROWTYPE;
  v_po_number text;
  v_subtotal numeric(12, 2);
  v_sgst numeric(12, 2);
  v_grand numeric(12, 2);
  v_first_item public.procurement_order_items%ROWTYPE;
  v_sub_ids jsonb;
  v_item RECORD;
  v_now_iso text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_disp text := to_char(now(), 'DD/MM/YYYY');
BEGIN
  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.status IN ('Cancelled', 'Draft') THEN
    RETURN;
  END IF;

  FOR v_vendor IN
    SELECT DISTINCT v.*
    FROM public.procurement_order_items poi
    JOIN public.vendors v ON v.id = poi.vendor_id
    WHERE poi.order_id = v_order.id
      AND poi.vendor_id IS NOT NULL
      AND lower(COALESCE(poi.item_status, '')) <> 'cancelled'
      AND v.archived = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.purchase_orders po
        JOIN public.purchase_order_items poitem ON poitem.purchase_order_id = po.id
        WHERE po.order_number = v_order.order_number
          AND po.status <> 'Cancelled'
          AND lower(COALESCE(poitem.item_status, '')) <> 'cancelled'
          AND poitem.sub_order_id = poi.sub_order_id
      )
  LOOP
    -- Reuse an existing Draft PO for the same order and vendor if one already exists
    SELECT * INTO v_po
    FROM public.purchase_orders
    WHERE order_number = v_order.order_number
      AND vendor_id = v_vendor.id
      AND status = 'Draft'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
      LOOP
        v_po_number := public.allocate_document_number('PO', NULL);
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM public.purchase_orders po_chk WHERE po_chk.po_number = v_po_number
        );
      END LOOP;

      SELECT * INTO v_first_item
      FROM public.procurement_order_items poi
      WHERE poi.order_id = v_order.id
        AND poi.vendor_id = v_vendor.id
        AND lower(COALESCE(poi.item_status, '')) <> 'cancelled'
        AND NOT EXISTS (
          SELECT 1
          FROM public.purchase_orders po
          JOIN public.purchase_order_items poitem ON poitem.purchase_order_id = po.id
          WHERE po.order_number = v_order.order_number
            AND po.status <> 'Cancelled'
            AND lower(COALESCE(poitem.item_status, '')) <> 'cancelled'
            AND poitem.sub_order_id = poi.sub_order_id
        )
      ORDER BY poi.sub_order_id ASC
      LIMIT 1;

      SELECT
        COALESCE(SUM(COALESCE(NULLIF(landed_cost, 0), NULLIF(vendor_price, 0), unit_price) * quantity), 0),
        COALESCE(ROUND(SUM(COALESCE(NULLIF(landed_cost, 0), NULLIF(vendor_price, 0), unit_price) * quantity * (COALESCE(gst_rate, 18) / 2.0) / 100.0), 2), 0),
        COALESCE(jsonb_agg(sub_order_id ORDER BY sub_order_id), '[]'::jsonb)
      INTO v_subtotal, v_sgst, v_sub_ids
      FROM public.procurement_order_items poi
      WHERE poi.order_id = v_order.id
        AND poi.vendor_id = v_vendor.id
        AND lower(COALESCE(poi.item_status, '')) <> 'cancelled'
        AND NOT EXISTS (
          SELECT 1
          FROM public.purchase_orders po
          JOIN public.purchase_order_items poitem ON poitem.purchase_order_id = po.id
          WHERE po.order_number = v_order.order_number
            AND po.status <> 'Cancelled'
            AND lower(COALESCE(poitem.item_status, '')) <> 'cancelled'
            AND poitem.sub_order_id = poi.sub_order_id
        );

      v_grand := v_subtotal + v_sgst + v_sgst;

      INSERT INTO public.purchase_orders (
        po_number, order_id, order_number, client_id, vendor_id,
        vendor_name, vendor_contact, vendor_email, vendor_phone, vendor_gstin,
        vendor_address, vendor_address_line1, vendor_address_line2, vendor_city, vendor_state, vendor_pincode,
        sub_order_id, sub_order_ids, primary_item, primary_sku, category, hsn_code, specs,
        qty, unit_price, subtotal, sgst_pct, cgst_pct, sgst_amt, cgst_amt, grand_total,
        payment_terms, status, stock_consumed, created_on, created_on_display, created_by, updated_by
      ) VALUES (
        v_po_number, v_order.id, v_order.order_number, v_order.client_id, v_vendor.id,
        v_vendor.name, v_vendor.primary_contact, v_vendor.email, v_vendor.phone, v_vendor.tax_id,
        v_vendor.address, v_vendor.address_line1, v_vendor.address_line2, v_vendor.city, v_vendor.state, v_vendor.zip_code,
        v_first_item.sub_order_id, v_sub_ids, v_first_item.product_name, v_first_item.product_code,
        v_first_item.category, v_first_item.hsn_snapshot, COALESCE(v_first_item.specs, '[]'::jsonb),
        v_first_item.quantity, COALESCE(NULLIF(v_first_item.landed_cost, 0), NULLIF(v_first_item.vendor_price, 0), v_first_item.unit_price),
        v_subtotal, COALESCE(v_first_item.gst_rate, 18) / 2.0, COALESCE(v_first_item.gst_rate, 18) / 2.0,
        v_sgst, v_sgst, v_grand,
        COALESCE(NULLIF(btrim(p_payment_terms), ''), 'Net 30'), 'Draft', false, v_now_iso, v_disp, p_actor_uid, p_actor_uid
      )
      RETURNING * INTO v_po;

      INSERT INTO public.purchase_order_status_history (
        purchase_order_id, event_id, kind, new_status, note_text, actor_user_id, actor_name, initials, display_date
      ) VALUES (
        v_po.id, 'po_created_' || v_po.po_number, 'activity', 'Draft',
        'Draft PO ' || v_po.po_number || ' created for order ' || v_order.order_number || '.',
        p_actor_uid, 'System', 'SY', v_disp
      ) ON CONFLICT (event_id) DO NOTHING;
    END IF;

    -- Insert all unallocated items for this vendor into the vendor's Draft PO
    FOR v_item IN
      SELECT poi.*
      FROM public.procurement_order_items poi
      WHERE poi.order_id = v_order.id
        AND poi.vendor_id = v_vendor.id
        AND lower(COALESCE(poi.item_status, '')) <> 'cancelled'
        AND NOT EXISTS (
          SELECT 1
          FROM public.purchase_orders po
          JOIN public.purchase_order_items poitem ON poitem.purchase_order_id = po.id
          WHERE po.order_number = v_order.order_number
            AND po.status <> 'Cancelled'
            AND lower(COALESCE(poitem.item_status, '')) <> 'cancelled'
            AND poitem.sub_order_id = poi.sub_order_id
        )
    LOOP
      INSERT INTO public.purchase_order_items (
        purchase_order_id, order_item_id, sub_order_id, master_catalogue_item_id, vendor_product_id,
        item_name, sku, product_code, category, hsn_code, specs,
        qty, unit_price, line_subtotal, gst_pct, product_type, commercial_terms, configuration, configuration_price_adjustment
      ) VALUES (
        v_po.id, v_item.id, v_item.sub_order_id, v_item.master_catalogue_item_id, v_item.vendor_product_id,
        v_item.product_name, v_item.sku_code, v_item.product_code, v_item.category, v_item.hsn_snapshot, COALESCE(v_item.specs, '[]'::jsonb),
        v_item.quantity,
        COALESCE(NULLIF(v_item.landed_cost, 0), NULLIF(v_item.vendor_price, 0), v_item.unit_price),
        COALESCE(NULLIF(v_item.landed_cost, 0), NULLIF(v_item.vendor_price, 0), v_item.unit_price) * v_item.quantity,
        COALESCE(v_item.gst_rate, 18), v_item.product_type, COALESCE(v_item.commercial_terms, '{}'::jsonb),
        COALESCE(v_item.configuration, '{}'::jsonb), COALESCE(v_item.configuration_price_adjustment, 0)
      );
    END LOOP;

    -- Recalculate Draft PO header totals and sub_order_ids across all its active lines
    SELECT
      COALESCE(SUM(line_subtotal), 0),
      COALESCE(ROUND(SUM(line_subtotal * (COALESCE(gst_pct, 18) / 2.0) / 100.0), 2), 0),
      COALESCE(jsonb_agg(sub_order_id ORDER BY sub_order_id), '[]'::jsonb)
    INTO v_subtotal, v_sgst, v_sub_ids
    FROM public.purchase_order_items
    WHERE purchase_order_id = v_po.id
      AND lower(COALESCE(item_status, '')) <> 'cancelled';

    v_grand := v_subtotal + v_sgst + v_sgst;

    UPDATE public.purchase_orders
    SET sub_order_ids = v_sub_ids,
        subtotal = v_subtotal,
        sgst_amt = v_sgst,
        cgst_amt = v_sgst,
        grand_total = v_grand,
        updated_at = now()
    WHERE id = v_po.id
    RETURNING * INTO v_po;

    RETURN NEXT v_po;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._internal_create_draft_pos_for_order(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
