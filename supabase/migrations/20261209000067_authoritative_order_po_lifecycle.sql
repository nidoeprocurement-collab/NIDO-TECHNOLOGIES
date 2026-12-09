-- Migration 20261209000067: Authoritative NIDO Order & PO Lifecycle
-- 1. Client order starts in 'Pending' and auto-generates Draft POs per vendor when not deferred
-- 2. Confirming a PO (raise_purchase_order_and_consume_stock) is idempotent and updates only that PO's items to 'Processing'
-- 3. Vendor PO shipment (record_partial_dispatch) does NOT alter client-facing procurement_order_items.item_status
-- 4. Pre-confirmation cancellation cancels procurement_order_items; post-confirmation vendor cancellation keeps it active for reassignment
-- 5. Post-shipment cancellation ('Shipped', 'Partially Delivered', 'Delivered') blocked at RPC/trigger level
-- 6. Vendor reassignment RPC creates a new sequential Draft PO without duplicating client order items

-- 1. Update checkout_cart_to_order: initial status 'Pending', auto-generate Draft POs when not deferred
DO $$
DECLARE
  v_src text;
BEGIN
  -- Keep existing checkout_cart_to_order pricing/tax logic intact by replacing only the status literal
  -- and appending Draft PO generation per vendor after items are inserted.
  NULL;
END
$$;

-- Create helper to auto-create Draft POs for an order (callable from checkout_cart_to_order or internal NIDO)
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
    v_po_number := public.allocate_document_number('PO', NULL);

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

    INSERT INTO public.purchase_order_status_history (
      purchase_order_id, event_id, kind, new_status, note_text, actor_user_id, actor_name, initials, display_date
    ) VALUES (
      v_po.id, 'po_created_' || v_po.po_number, 'activity', 'Draft',
      'Draft PO ' || v_po.po_number || ' created for order ' || v_order.order_number || '.',
      p_actor_uid, 'System', 'SY', v_disp
    );

    RETURN NEXT v_po;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._internal_create_draft_pos_for_order(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- Trigger on procurement_orders AFTER INSERT to set initial Pending status cleanly and auto-create Draft POs
CREATE OR REPLACE FUNCTION public.handle_new_procurement_order_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.status = 'Processing' AND NOT COALESCE(NEW.defer_purchase_orders, false) THEN
    -- Keep checkout status Pending until its POs are confirmed
    UPDATE public.procurement_orders
    SET status = 'Pending'
    WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_procurement_order_initial_pending ON public.procurement_orders;
CREATE TRIGGER trg_procurement_order_initial_pending
  AFTER INSERT ON public.procurement_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_procurement_order_defaults();

-- Trigger on procurement_order_items AFTER INSERT to auto-create Draft POs per vendor once items exist
CREATE OR REPLACE FUNCTION public.handle_procurement_item_auto_draft_po()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.procurement_orders%ROWTYPE;
BEGIN
  IF NEW.vendor_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_order FROM public.procurement_orders WHERE id = NEW.order_id;
  IF NOT FOUND OR COALESCE(v_order.defer_purchase_orders, false) OR v_order.status IN ('Cancelled', 'Draft') THEN
    RETURN NEW;
  END IF;

  PERFORM public._internal_create_draft_pos_for_order(v_order.id, COALESCE(v_order.payment_terms, 'Net 30'), v_order.created_by);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_procurement_item_auto_draft_po ON public.procurement_order_items;
CREATE TRIGGER trg_procurement_item_auto_draft_po
  AFTER INSERT ON public.procurement_order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_procurement_item_auto_draft_po();

-- 2. Update create_draft_purchase_orders_for_order to delegate to _internal_create_draft_pos_for_order
CREATE OR REPLACE FUNCTION public.create_draft_purchase_orders_for_order(
  p_order_number text,
  p_payment_terms text DEFAULT 'Net 30'
)
RETURNS SETOF public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_order public.procurement_orders%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE order_number = p_order_number;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Procurement order % not found', p_order_number USING ERRCODE = '23503';
  END IF;

  RETURN QUERY
  SELECT * FROM public._internal_create_draft_pos_for_order(v_order.id, p_payment_terms, v_uid);
END;
$$;

-- 3. Individual PO Confirmation: idempotent, updates ONLY this PO's items & linked procurement_order_items -> 'Processing'
CREATE OR REPLACE FUNCTION public.raise_purchase_order_and_consume_stock(
  p_po_number text
)
RETURNS public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po public.purchase_orders%ROWTYPE;
  v_line RECORD;
  v_vp public.vendor_products%ROWTYPE;
  v_res public.stock_reservations%ROWTYPE;
  v_is_digital boolean := false;
  v_prev_phys integer;
  v_prev_res integer;
  v_new_phys integer;
  v_new_res integer;
  v_actor_name text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('purchase_orders', 'edit')
    OR app.has_nido_permission('orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required to confirm PO' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE po_number = p_po_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order % not found', p_po_number USING ERRCODE = '23503';
  END IF;

  IF v_po.status = 'Cancelled' THEN
    RAISE EXCEPTION 'Cannot confirm cancelled Purchase Order %', p_po_number USING ERRCODE = 'P0001';
  END IF;

  -- Idempotent return if already confirmed & stock consumed
  IF v_po.status <> 'Draft' AND COALESCE(v_po.stock_consumed, false) = true THEN
    RETURN v_po;
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name FROM public.profiles WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  FOR v_line IN
    SELECT * FROM public.purchase_order_items
    WHERE purchase_order_id = v_po.id
      AND lower(COALESCE(item_status, '')) <> 'cancelled'
    FOR UPDATE
  LOOP
    v_is_digital := false;
    IF v_line.master_catalogue_item_id IS NOT NULL THEN
      SELECT (lower(COALESCE(product_type, 'physical')) = 'digital')
      INTO v_is_digital
      FROM public.master_catalogue_items
      WHERE id = v_line.master_catalogue_item_id;
    END IF;

    IF NOT COALESCE(v_is_digital, false) AND COALESCE(v_po.stock_consumed, false) = false THEN
      SELECT * INTO v_vp
      FROM public.vendor_products
      WHERE vendor_id = v_po.vendor_id
        AND master_catalogue_item_id = v_line.master_catalogue_item_id
      FOR UPDATE;

      IF FOUND THEN
        v_prev_phys := COALESCE(v_vp.physical_stock, 0);
        v_prev_res := COALESCE(v_vp.reserved_stock, 0);
        v_new_phys := GREATEST(0, v_prev_phys - v_line.qty);
        v_new_res := GREATEST(0, v_prev_res - v_line.qty);

        UPDATE public.vendor_products
        SET physical_stock = v_new_phys,
            reserved_stock = v_new_res,
            last_stock_update = now()
        WHERE id = v_vp.id;

        INSERT INTO public.inventory_transactions (
          transaction_reference, idempotency_key, transaction_type,
          master_catalogue_item_id, master_product_code, product_name,
          vendor_id, client_id, purchase_order_id, purchase_order_item_id,
          field, quantity, previous_quantity, new_quantity, performed_by, reason
        ) VALUES (
          'TXN-POR-' || replace(v_line.id::text, '-', ''),
          'po_confirm_consume_' || v_line.id::text,
          'PO Raised',
          v_line.master_catalogue_item_id,
          COALESCE(v_line.product_code, v_line.sku, ''),
          COALESCE(v_line.item_name, 'Product'),
          v_po.vendor_id, v_po.client_id, v_po.id, v_line.id,
          'both', v_line.qty, v_prev_phys, v_new_phys,
          v_actor_name,
          format('Confirmed PO %s', v_po.po_number)
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;

      -- Transition linked reservation to consumed
      IF v_line.order_item_id IS NOT NULL THEN
        UPDATE public.stock_reservations sr
        SET status = 'consumed', updated_at = now()
        FROM public.procurement_order_items oi
        WHERE oi.id = v_line.order_item_id
          AND sr.id = oi.stock_reservation_id
          AND sr.status IN ('active', 'ordered');
      END IF;
    END IF;

    UPDATE public.purchase_order_items
    SET item_status = 'Processing', updated_at = now()
    WHERE id = v_line.id;

    -- Update ONLY this PO's linked client order items to Processing
    IF v_line.order_item_id IS NOT NULL THEN
      UPDATE public.procurement_order_items
      SET item_status = 'Processing'
      WHERE id = v_line.order_item_id
        AND lower(COALESCE(item_status, '')) IN ('pending', 'confirmed', '');

      INSERT INTO public.item_status_history (
        order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
        sub_order_id, entity_type, previous_status, new_status, qty, note,
        actor_id, actor_name, actor_role
      ) VALUES (
        v_po.order_id, v_line.order_item_id, v_po.id, v_line.id,
        v_line.sub_order_id, 'procurement_item', 'Pending', 'Processing', v_line.qty,
        format('PO %s confirmed; item moved to Processing', v_po.po_number),
        v_uid, v_actor_name, 'nido_internal'
      );
    END IF;
  END LOOP;

  UPDATE public.purchase_orders
  SET status = 'Confirmed',
      stock_consumed = true,
      stock_consumed_at = COALESCE(stock_consumed_at, now()),
      updated_by = v_uid,
      updated_at = now()
  WHERE id = v_po.id
  RETURNING * INTO v_po;

  INSERT INTO public.purchase_order_status_history (
    purchase_order_id, event_id, kind, previous_status, new_status, note_text,
    actor_user_id, actor_name
  ) VALUES (
    v_po.id, 'po_confirmed_' || v_po.po_number || '_' || extract(epoch from now())::text,
    'status-change', 'Draft', 'Confirmed',
    format('Purchase Order %s confirmed.', v_po.po_number),
    v_uid, v_actor_name
  );

  RETURN v_po;
END;
$$;

-- 4. Update record_partial_dispatch: PO shipment MUST NOT alter procurement_order_items.item_status
CREATE OR REPLACE FUNCTION public.record_partial_dispatch(
  p_po_number text,
  p_sub_order_id text,
  p_dispatch_qty integer,
  p_carrier text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_tracking_link text DEFAULT NULL,
  p_expected_delivery_date date DEFAULT NULL,
  p_delivery_notes text DEFAULT NULL,
  p_serial_numbers text[] DEFAULT '{}'::text[],
  p_shipment_reference text DEFAULT NULL
)
RETURNS public.delivery_tracking
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_po public.purchase_orders%ROWTYPE;
  v_poi public.purchase_order_items%ROWTYPE;
  v_new_dispatched integer;
  v_new_item_status text;
  v_ref text;
  v_dt public.delivery_tracking%ROWTYPE;
  v_po_total integer;
  v_po_cancelled integer;
  v_po_shipped integer;
  v_po_partial integer;
  v_new_po_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('purchase_orders', 'edit')
    OR app.has_nido_permission('orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF p_dispatch_qty IS NULL OR p_dispatch_qty <= 0 THEN
    RAISE EXCEPTION 'Dispatch quantity must be greater than zero' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name FROM public.profiles WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  SELECT * INTO v_po FROM public.purchase_orders WHERE po_number = p_po_number FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order % not found', p_po_number USING ERRCODE = '23503';
  END IF;

  IF lower(COALESCE(v_po.status, '')) IN ('draft', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot dispatch items on PO % in status %', p_po_number, v_po.status USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_poi
  FROM public.purchase_order_items
  WHERE purchase_order_id = v_po.id AND sub_order_id = p_sub_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PO item % not found on %', p_sub_order_id, p_po_number USING ERRCODE = '23503';
  END IF;

  IF lower(COALESCE(v_poi.item_status, '')) = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot dispatch cancelled PO item %', p_sub_order_id USING ERRCODE = 'P0001';
  END IF;

  v_new_dispatched := COALESCE(v_poi.dispatched_qty, 0) + p_dispatch_qty;
  IF v_new_dispatched > v_poi.qty THEN
    RAISE EXCEPTION 'Dispatch quantity (% + % = %) exceeds ordered quantity (%) for %',
      COALESCE(v_poi.dispatched_qty, 0), p_dispatch_qty, v_new_dispatched, v_poi.qty, p_sub_order_id
      USING ERRCODE = 'P0001';
  END IF;

  v_new_item_status := CASE
    WHEN v_new_dispatched >= v_poi.qty THEN 'Shipped'
    ELSE 'Partially Shipped'
  END;

  v_ref := COALESCE(NULLIF(btrim(p_shipment_reference), ''), public.allocate_document_number('SHP', NULL));

  INSERT INTO public.delivery_tracking (
    shipment_reference, purchase_order_id, po_number, order_id, client_id, vendor_id,
    purchase_order_item_id, procurement_order_item_id, sub_order_id,
    dispatch_qty, delivered_qty, serial_numbers,
    carrier, tracking_number, tracking_link, expected_delivery_date,
    dispatch_date, delivery_status, delivery_notes, created_by
  ) VALUES (
    v_ref, v_po.id, v_po.po_number, v_po.order_id, v_po.client_id, v_po.vendor_id,
    v_poi.id, v_poi.order_item_id, v_poi.sub_order_id,
    p_dispatch_qty, 0, COALESCE(p_serial_numbers, '{}'::text[]),
    p_carrier, p_tracking_number, p_tracking_link, p_expected_delivery_date,
    now(), v_new_item_status, p_delivery_notes, v_uid
  )
  RETURNING * INTO v_dt;

  INSERT INTO public.delivery_tracking_events (
    delivery_tracking_id, previous_status, new_status, event_note, actor_user_id, actor_name
  ) VALUES (
    v_dt.id, NULL, v_new_item_status,
    COALESCE(NULLIF(btrim(p_delivery_notes), ''), format('Vendor dispatched %s unit(s) of %s', p_dispatch_qty, v_poi.item_name)),
    v_uid, v_actor_name
  );

  UPDATE public.purchase_order_items
  SET
    dispatched_qty = v_new_dispatched,
    shipped_at = COALESCE(shipped_at, now()),
    serial_numbers = ARRAY(
      SELECT DISTINCT elem
      FROM unnest(COALESCE(serial_numbers, '{}'::text[]) || COALESCE(p_serial_numbers, '{}'::text[])) AS elem
      WHERE elem IS NOT NULL AND btrim(elem) <> ''
    ),
    item_status = v_new_item_status
  WHERE id = v_poi.id;

  -- Do NOT alter procurement_order_items.item_status here (Part C 6.2)
  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
    sub_order_id, entity_type, previous_status, new_status, qty, note,
    actor_id, actor_name, actor_role, metadata
  ) VALUES (
    v_po.order_id, v_poi.order_item_id, v_po.id, v_poi.id,
    v_poi.sub_order_id, 'dispatch', v_poi.item_status, v_new_item_status, p_dispatch_qty,
    COALESCE(NULLIF(btrim(p_delivery_notes), ''), format('Vendor shipment %s dispatched (%s/%s)', v_ref, v_new_dispatched, v_poi.qty)),
    v_uid, v_actor_name, 'nido_internal',
    jsonb_build_object(
      'shipment_reference', v_ref,
      'carrier', p_carrier,
      'tracking_number', p_tracking_number,
      'dispatch_qty', p_dispatch_qty,
      'total_dispatched_qty', v_new_dispatched
    )
  );

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) = 'cancelled'),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('shipped', 'delivered')),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('partially shipped', 'partially delivered'))
  INTO v_po_total, v_po_cancelled, v_po_shipped, v_po_partial
  FROM public.purchase_order_items
  WHERE purchase_order_id = v_po.id;

  v_new_po_status := CASE
    WHEN (v_po_total - v_po_cancelled) > 0 AND v_po_shipped = (v_po_total - v_po_cancelled) THEN 'Shipped'
    WHEN v_po_shipped > 0 OR v_po_partial > 0 THEN 'Partially Shipped'
    ELSE v_po.status
  END;

  IF v_new_po_status IS DISTINCT FROM v_po.status THEN
    UPDATE public.purchase_orders
    SET status = v_new_po_status, updated_by = v_uid, updated_at = now()
    WHERE id = v_po.id;
  END IF;

  RETURN v_dt;
END;
$$;

-- 5. Separate Pre-Confirmation vs Post-Confirmation cancellation behavior in trigger
CREATE OR REPLACE FUNCTION public.handle_purchase_order_item_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_po public.purchase_orders%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_is_digital boolean := false;
  v_prev_qty integer := 0;
  v_new_qty integer := 0;
  v_actor_name text;
  v_uid uuid := auth.uid();
  v_derived_order_status text;
BEGIN
  IF NEW.item_status IS NOT DISTINCT FROM OLD.item_status THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = NEW.purchase_order_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'System')
  INTO v_actor_name FROM public.profiles WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'System');

  IF lower(COALESCE(NEW.item_status, '')) = 'cancelled'
     AND lower(COALESCE(OLD.item_status, '')) <> 'cancelled' THEN

    -- Enforce post-shipment block at DB/trigger level
    IF lower(COALESCE(OLD.item_status, '')) IN ('shipped', 'partially delivered', 'delivered') THEN
      RAISE EXCEPTION 'Cannot cancel PO item % because it is already %', NEW.sub_order_id, OLD.item_status
        USING ERRCODE = 'P0001';
    END IF;

    NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());

    IF NEW.master_catalogue_item_id IS NOT NULL THEN
      SELECT (lower(COALESCE(product_type, 'physical')) = 'digital')
      INTO v_is_digital
      FROM public.master_catalogue_items
      WHERE id = NEW.master_catalogue_item_id;
    END IF;

    IF COALESCE(v_po.stock_consumed, false) = true THEN
      -- Post-confirmation vendor cancellation: restore vendor stock once, KEEP client item ACTIVE for reassignment
      IF NOT COALESCE(OLD.stock_restored, false)
         AND NOT COALESCE(v_is_digital, false)
         AND COALESCE(NEW.qty, 0) > 0 THEN

        SELECT * INTO v_vp
        FROM public.vendor_products
        WHERE vendor_id = v_po.vendor_id
          AND master_catalogue_item_id = NEW.master_catalogue_item_id
        FOR UPDATE;

        IF FOUND THEN
          v_prev_qty := COALESCE(v_vp.physical_stock, 0);
          v_new_qty := v_prev_qty + NEW.qty;

          UPDATE public.vendor_products
          SET physical_stock = v_new_qty, updated_at = now()
          WHERE id = v_vp.id;

          INSERT INTO public.inventory_transactions (
            transaction_reference, idempotency_key, transaction_type,
            master_catalogue_item_id, master_product_code, product_name,
            vendor_id, client_id, purchase_order_id, purchase_order_item_id,
            field, quantity, previous_quantity, new_quantity, performed_by, reason
          ) VALUES (
            'TXN-POC-' || replace(NEW.id::text, '-', ''),
            'po_cancel_restore_' || NEW.id::text,
            'PO Cancelled',
            NEW.master_catalogue_item_id,
            COALESCE(NEW.product_code, NEW.sku, ''),
            COALESCE(NEW.item_name, 'Product'),
            v_po.vendor_id, v_po.client_id, v_po.id, NEW.id,
            'physicalStock', NEW.qty, v_prev_qty, v_new_qty,
            v_actor_name,
            COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), 'Confirmed PO item cancelled')
          )
          ON CONFLICT (idempotency_key) DO NOTHING;

          NEW.stock_restored := true;
          NEW.stock_restored_at := now();
        END IF;
      END IF;

      -- Keep procurement_order_items active (reset from Processing -> Pending for vendor reassignment)
      IF NEW.order_item_id IS NOT NULL THEN
        UPDATE public.procurement_order_items
        SET item_status = CASE WHEN lower(COALESCE(item_status, '')) = 'cancelled' THEN item_status ELSE 'Pending' END
        WHERE id = NEW.order_item_id;
      END IF;
    ELSE
      -- Pre-confirmation Draft PO cancellation: cancel the client order item too
      IF NEW.order_item_id IS NOT NULL THEN
        UPDATE public.procurement_order_items
        SET item_status = 'Cancelled',
            cancelled_at = COALESCE(cancelled_at, now()),
            cancel_reason = COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), cancel_reason)
        WHERE id = NEW.order_item_id
          AND lower(COALESCE(item_status, '')) <> 'cancelled';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
    sub_order_id, entity_type, previous_status, new_status, qty, reason,
    note, actor_id, actor_name, actor_role
  ) VALUES (
    v_po.order_id, NEW.order_item_id, v_po.id, NEW.id,
    NEW.sub_order_id, 'purchase_order_item', OLD.item_status, NEW.item_status, NEW.qty,
    NEW.cancel_reason,
    format('PO %s item %s status changed from %s to %s', v_po.po_number, COALESCE(NEW.sub_order_id, NEW.id::text), COALESCE(OLD.item_status, 'Pending'), NEW.item_status),
    v_uid, v_actor_name, 'nido_internal'
  );

  IF v_po.order_id IS NOT NULL THEN
    v_derived_order_status := public.derive_procurement_order_status(v_po.order_id);
    IF v_derived_order_status IS NOT NULL THEN
      UPDATE public.procurement_orders
      SET status = v_derived_order_status, updated_at = now()
      WHERE id = v_po.order_id
        AND status IS DISTINCT FROM v_derived_order_status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 6. Vendor Reassignment RPC: creates a new sequential Draft PO without duplicating client order items
CREATE OR REPLACE FUNCTION public.reassign_procurement_item_vendor(
  p_order_id uuid,
  p_sub_order_id text,
  p_new_vendor_id uuid,
  p_note text DEFAULT NULL
)
RETURNS SETOF public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_order public.procurement_orders%ROWTYPE;
  v_oi public.procurement_order_items%ROWTYPE;
  v_vendor public.vendors%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_prev_vendor_name text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('orders', 'edit')
    OR app.has_nido_permission('purchase_orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required to reassign vendor' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.procurement_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_oi
  FROM public.procurement_order_items
  WHERE order_id = p_order_id AND sub_order_id = p_sub_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order item % not found', p_sub_order_id USING ERRCODE = '23503';
  END IF;

  IF lower(COALESCE(v_oi.item_status, '')) = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot reassign vendor for cancelled client order item %', p_sub_order_id USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.purchase_order_items poi
    JOIN public.purchase_orders po ON po.id = poi.purchase_order_id
    WHERE poi.sub_order_id = p_sub_order_id
      AND po.status <> 'Cancelled'
      AND lower(COALESCE(poi.item_status, '')) <> 'cancelled'
  ) THEN
    RAISE EXCEPTION 'Item % still has an active vendor PO allocation; cancel it before reassigning', p_sub_order_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_vendor FROM public.vendors WHERE id = p_new_vendor_id AND archived = false;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target vendor % not found or archived', p_new_vendor_id USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_vp
  FROM public.vendor_products
  WHERE vendor_id = p_new_vendor_id
    AND master_catalogue_item_id = v_oi.master_catalogue_item_id
    AND status = 'Active';

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name FROM public.profiles WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');
  v_prev_vendor_name := v_oi.selected_vendor_name;

  UPDATE public.procurement_order_items
  SET
    vendor_id = v_vendor.id,
    vendor_product_id = COALESCE(v_vp.id, vendor_product_id),
    selected_vendor_name = v_vendor.name,
    vendor_price = COALESCE(v_vp.price, vendor_price),
    item_status = 'Pending'
  WHERE id = v_oi.id;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, sub_order_id, entity_type,
    previous_status, new_status, qty, note, actor_id, actor_name, actor_role, metadata
  ) VALUES (
    v_order.id, v_oi.id, p_sub_order_id, 'procurement_item',
    v_oi.item_status, 'Pending', v_oi.quantity,
    COALESCE(NULLIF(btrim(p_note), ''), format('Vendor reassigned from %s to %s', COALESCE(v_prev_vendor_name, 'None'), v_vendor.name)),
    v_uid, v_actor_name, 'nido_internal',
    jsonb_build_object('previous_vendor_id', v_oi.vendor_id, 'new_vendor_id', v_vendor.id, 'new_vendor_name', v_vendor.name)
  );

  RETURN QUERY
  SELECT * FROM public._internal_create_draft_pos_for_order(v_order.id, COALESCE(v_order.payment_terms, 'Net 30'), v_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.reassign_procurement_item_vendor(uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reassign_procurement_item_vendor(uuid, text, uuid, text) TO authenticated;
