-- Migration 20261208000062: Item-level partial dispatch and delivery confirmation RPCs.

ALTER TABLE public.delivery_tracking
  ADD COLUMN IF NOT EXISTS purchase_order_item_id uuid NULL REFERENCES public.purchase_order_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS procurement_order_item_id uuid NULL REFERENCES public.procurement_order_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sub_order_id text NULL,
  ADD COLUMN IF NOT EXISTS dispatch_qty integer NULL,
  ADD COLUMN IF NOT EXISTS delivered_qty integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS serial_numbers text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'delivery_tracking_dispatch_qty_chk'
  ) THEN
    ALTER TABLE public.delivery_tracking
      ADD CONSTRAINT delivery_tracking_dispatch_qty_chk
      CHECK (
        (dispatch_qty IS NULL OR dispatch_qty > 0)
        AND delivered_qty >= 0
        AND (dispatch_qty IS NULL OR delivered_qty <= dispatch_qty)
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_delivery_tracking_po_item
  ON public.delivery_tracking(purchase_order_item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_delivery_tracking_sub_order
  ON public.delivery_tracking(sub_order_id, created_at DESC);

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
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE po_number = p_po_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order % not found', p_po_number USING ERRCODE = '23503';
  END IF;

  IF lower(COALESCE(v_po.status, '')) IN ('draft', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot dispatch items on PO % in status %', p_po_number, v_po.status USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_poi
  FROM public.purchase_order_items
  WHERE purchase_order_id = v_po.id
    AND sub_order_id = p_sub_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PO item % not found on %', p_sub_order_id, p_po_number USING ERRCODE = '23503';
  END IF;

  IF lower(COALESCE(v_poi.item_status, '')) = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot dispatch cancelled PO item %', p_sub_order_id USING ERRCODE = 'P0001';
  END IF;

  v_new_dispatched := COALESCE(v_poi.dispatched_qty, 0) + p_dispatch_qty;
  IF v_new_dispatched > v_poi.quantity THEN
    RAISE EXCEPTION 'Dispatch quantity (% + % = %) exceeds ordered quantity (%) for %',
      COALESCE(v_poi.dispatched_qty, 0), p_dispatch_qty, v_new_dispatched, v_poi.quantity, p_sub_order_id
      USING ERRCODE = 'P0001';
  END IF;

  v_new_item_status := CASE
    WHEN v_new_dispatched >= v_poi.quantity THEN 'Shipped'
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
    COALESCE(NULLIF(btrim(p_delivery_notes), ''), format('Dispatched %s unit(s) of %s', p_dispatch_qty, v_poi.product_name)),
    v_uid, v_actor_name
  );

  UPDATE public.purchase_order_items
  SET
    dispatched_qty = v_new_dispatched,
    shipped_at = COALESCE(shipped_at, now()),
    carrier = COALESCE(NULLIF(btrim(p_carrier), ''), carrier),
    tracking_number = COALESCE(NULLIF(btrim(p_tracking_number), ''), tracking_number),
    tracking_link = COALESCE(NULLIF(btrim(p_tracking_link), ''), tracking_link),
    serial_numbers = ARRAY(
      SELECT DISTINCT elem
      FROM unnest(COALESCE(serial_numbers, '{}'::text[]) || COALESCE(p_serial_numbers, '{}'::text[])) AS elem
      WHERE elem IS NOT NULL AND btrim(elem) <> ''
    ),
    item_status = v_new_item_status
  WHERE id = v_poi.id;

  IF v_poi.order_item_id IS NOT NULL THEN
    UPDATE public.procurement_order_items
    SET
      dispatched_qty = v_new_dispatched,
      shipped_at = COALESCE(shipped_at, now()),
      carrier = COALESCE(NULLIF(btrim(p_carrier), ''), carrier),
      tracking_number = COALESCE(NULLIF(btrim(p_tracking_number), ''), tracking_number),
      tracking_link = COALESCE(NULLIF(btrim(p_tracking_link), ''), tracking_link),
      dispatch_notes = COALESCE(NULLIF(btrim(p_delivery_notes), ''), dispatch_notes),
      serial_numbers = ARRAY(
        SELECT DISTINCT elem
        FROM unnest(COALESCE(serial_numbers, '{}'::text[]) || COALESCE(p_serial_numbers, '{}'::text[])) AS elem
        WHERE elem IS NOT NULL AND btrim(elem) <> ''
      ),
      item_status = v_new_item_status
    WHERE id = v_poi.order_item_id;
  END IF;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
    sub_order_id, entity_type, previous_status, new_status, qty, note,
    actor_id, actor_name, actor_role, metadata
  ) VALUES (
    v_po.order_id, v_poi.order_item_id, v_po.id, v_poi.id,
    v_poi.sub_order_id, 'dispatch', v_poi.item_status, v_new_item_status, p_dispatch_qty,
    COALESCE(NULLIF(btrim(p_delivery_notes), ''), format('Shipment %s dispatched (%s/%s)', v_ref, v_new_dispatched, v_poi.quantity)),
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

CREATE OR REPLACE FUNCTION public.confirm_dispatch_delivery(
  p_shipment_reference text,
  p_delivered_qty integer,
  p_received_by text DEFAULT NULL,
  p_proof_of_delivery text DEFAULT NULL,
  p_delivery_notes text DEFAULT NULL
)
RETURNS public.delivery_tracking
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_dt public.delivery_tracking%ROWTYPE;
  v_poi public.purchase_order_items%ROWTYPE;
  v_new_dt_delivered integer;
  v_new_dt_status text;
  v_total_item_delivered integer;
  v_new_item_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('purchase_orders', 'edit')
    OR app.has_nido_permission('orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF p_delivered_qty IS NULL OR p_delivered_qty <= 0 THEN
    RAISE EXCEPTION 'Delivered quantity must be greater than zero' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  SELECT * INTO v_dt
  FROM public.delivery_tracking
  WHERE shipment_reference = p_shipment_reference
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment % not found', p_shipment_reference USING ERRCODE = '23503';
  END IF;

  v_new_dt_delivered := COALESCE(v_dt.delivered_qty, 0) + p_delivered_qty;
  IF v_dt.dispatch_qty IS NOT NULL AND v_new_dt_delivered > v_dt.dispatch_qty THEN
    RAISE EXCEPTION 'Delivered quantity (% + % = %) exceeds dispatched quantity (%) for shipment %',
      COALESCE(v_dt.delivered_qty, 0), p_delivered_qty, v_new_dt_delivered, v_dt.dispatch_qty, p_shipment_reference
      USING ERRCODE = 'P0001';
  END IF;

  v_new_dt_status := CASE
    WHEN v_dt.dispatch_qty IS NULL OR v_new_dt_delivered >= v_dt.dispatch_qty THEN 'Delivered'
    ELSE 'Partially Delivered'
  END;

  UPDATE public.delivery_tracking
  SET
    delivered_qty = v_new_dt_delivered,
    delivery_status = v_new_dt_status,
    actual_delivery_date = COALESCE(actual_delivery_date, now()),
    received_by = COALESCE(NULLIF(btrim(p_received_by), ''), received_by),
    proof_of_delivery = COALESCE(NULLIF(btrim(p_proof_of_delivery), ''), proof_of_delivery),
    delivery_notes = COALESCE(NULLIF(btrim(p_delivery_notes), ''), delivery_notes),
    updated_at = now()
  WHERE id = v_dt.id
  RETURNING * INTO v_dt;

  INSERT INTO public.delivery_tracking_events (
    delivery_tracking_id, previous_status, new_status, event_note, actor_user_id, actor_name
  ) VALUES (
    v_dt.id, v_dt.delivery_status, v_new_dt_status,
    COALESCE(NULLIF(btrim(p_delivery_notes), ''), format('Delivered %s unit(s) for shipment %s', p_delivered_qty, p_shipment_reference)),
    v_uid, v_actor_name
  );

  IF v_dt.purchase_order_item_id IS NOT NULL THEN
    SELECT * INTO v_poi
    FROM public.purchase_order_items
    WHERE id = v_dt.purchase_order_item_id
    FOR UPDATE;

    IF FOUND THEN
      v_total_item_delivered := LEAST(v_poi.quantity, COALESCE(v_poi.delivered_qty, 0) + p_delivered_qty);
      v_new_item_status := CASE
        WHEN v_total_item_delivered >= v_poi.quantity THEN 'Delivered'
        ELSE 'Partially Delivered'
      END;

      UPDATE public.purchase_order_items
      SET
        delivered_qty = v_total_item_delivered,
        delivered_at = CASE WHEN v_new_item_status = 'Delivered' THEN COALESCE(delivered_at, now()) ELSE delivered_at END,
        item_status = v_new_item_status
      WHERE id = v_poi.id;

      IF v_poi.order_item_id IS NOT NULL THEN
        UPDATE public.procurement_order_items
        SET
          delivered_qty = v_total_item_delivered,
          delivered_at = CASE WHEN v_new_item_status = 'Delivered' THEN COALESCE(delivered_at, now()) ELSE delivered_at END,
          item_status = v_new_item_status
        WHERE id = v_poi.order_item_id;
      END IF;

      INSERT INTO public.item_status_history (
        order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
        sub_order_id, entity_type, previous_status, new_status, qty, note,
        actor_id, actor_name, actor_role, metadata
      ) VALUES (
        v_dt.order_id, v_poi.order_item_id, v_dt.purchase_order_id, v_poi.id,
        v_poi.sub_order_id, 'dispatch', v_poi.item_status, v_new_item_status, p_delivered_qty,
        COALESCE(NULLIF(btrim(p_delivery_notes), ''), format('Delivery confirmed for %s (%s/%s)', p_shipment_reference, v_total_item_delivered, v_poi.quantity)),
        v_uid, v_actor_name, 'nido_internal',
        jsonb_build_object('shipment_reference', p_shipment_reference, 'delivered_qty', p_delivered_qty, 'total_delivered_qty', v_total_item_delivered)
      );
    END IF;
  END IF;

  RETURN v_dt;
END;
$$;

REVOKE ALL ON FUNCTION public.record_partial_dispatch(text, text, integer, text, text, text, date, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_partial_dispatch(text, text, integer, text, text, text, date, text, text[], text) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_dispatch_delivery(text, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_dispatch_delivery(text, integer, text, text, text) TO authenticated;
