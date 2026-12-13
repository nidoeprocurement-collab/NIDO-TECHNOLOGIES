-- Migration 20261213000088:
-- Fix cancel_procurement_order_item stock_reservations lookup:
-- stock_reservations links via procurement_order_items.stock_reservation_id (id::text),
-- not an order_item_id column.

CREATE OR REPLACE FUNCTION public.cancel_procurement_order_item(
  p_order_id uuid,
  p_sub_order_id text,
  p_cancel_reason text DEFAULT NULL,
  p_event_id text DEFAULT NULL
)
RETURNS public.procurement_order_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_internal boolean := false;
  v_order public.procurement_orders%ROWTYPE;
  v_item public.procurement_order_items%ROWTYPE;
  v_prev_status text;
  v_actor_name text;
  v_event_id text;
  v_res RECORD;
  v_po RECORD;
  v_active_po_items integer;
  v_has_shipped_po_item boolean := false;
  v_derived_order_status text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_is_internal := app.is_nido_internal();

  IF v_is_internal AND NOT (
    app.has_nido_permission('orders', 'edit')
    OR app.has_nido_permission('purchase_orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO edit permission required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE id = p_order_id
    AND (v_is_internal OR client_id = app.current_client_id())
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or access denied' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_item
  FROM public.procurement_order_items
  WHERE order_id = p_order_id
    AND sub_order_id = p_sub_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order item % not found in order %', p_sub_order_id, p_order_id USING ERRCODE = '23503';
  END IF;

  v_prev_status := COALESCE(v_item.item_status, 'Pending');

  IF lower(v_prev_status) = 'cancelled' THEN
    RETURN v_item;
  END IF;

  IF lower(v_prev_status) IN (
    'shipped', 'partially shipped', 'partially delivered',
    'delivered', 'delivered to client', 'completed',
    'return request raised', 'return request accepted', 'return approved',
    'pickup scheduled', 'pickup done', 'return completed'
  ) THEN
    RAISE EXCEPTION 'Cannot cancel item % because its status is %', p_sub_order_id, v_prev_status
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_is_internal THEN
    IF now() - v_order.created_at > interval '2 hours' THEN
      RAISE EXCEPTION 'Cancellation is only available within 2 hours of placing the order.'
        USING ERRCODE = 'P0001';
    END IF;

    IF lower(COALESCE(v_item.product_type, '')) = 'digital'
       AND lower(v_prev_status) IN ('partially provisioned', 'provisioned', 'activated') THEN
      RAISE EXCEPTION 'Cancellation unavailable after a license is provisioned.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.purchase_order_items poi
    WHERE (poi.order_item_id = v_item.id OR poi.sub_order_id = v_item.sub_order_id)
      AND lower(COALESCE(poi.item_status, '')) IN ('shipped', 'partially delivered', 'delivered')
  ) INTO v_has_shipped_po_item;

  IF v_has_shipped_po_item THEN
    RAISE EXCEPTION 'Cannot cancel item % after shipment has started.', p_sub_order_id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_item.stock_reservation_id IS NOT NULL THEN
    FOR v_res IN
      SELECT * FROM public.stock_reservations
      WHERE id::text = v_item.stock_reservation_id
        AND status IN ('ordered', 'active')
      FOR UPDATE
    LOOP
      UPDATE public.vendor_products
      SET reserved_stock = GREATEST(0, COALESCE(reserved_stock, 0) - v_res.quantity),
          last_stock_update = now()
      WHERE id = v_res.vendor_product_id;

      UPDATE public.stock_reservations
      SET status = 'released', updated_at = now()
      WHERE id = v_res.id;
    END LOOP;
  END IF;

  UPDATE public.procurement_order_items
  SET item_status = 'Cancelled',
      cancelled_at = COALESCE(cancelled_at, now()),
      cancel_reason = COALESCE(NULLIF(btrim(p_cancel_reason), ''), cancel_reason),
      updated_at = now()
  WHERE id = v_item.id
  RETURNING * INTO v_item;

  UPDATE public.purchase_order_items poi
  SET item_status = 'Cancelled',
      cancelled_at = COALESCE(poi.cancelled_at, now()),
      cancel_reason = COALESCE(NULLIF(btrim(p_cancel_reason), ''), poi.cancel_reason),
      cancel_source = 'order-details'
  WHERE (poi.order_item_id = v_item.id OR poi.sub_order_id = v_item.sub_order_id)
    AND lower(COALESCE(poi.item_status, '')) <> 'cancelled';

  FOR v_po IN
    SELECT DISTINCT po.id
    FROM public.purchase_orders po
    JOIN public.purchase_order_items poi ON poi.purchase_order_id = po.id
    WHERE poi.order_item_id = v_item.id OR poi.sub_order_id = v_item.sub_order_id
  LOOP
    SELECT COUNT(*) INTO v_active_po_items
    FROM public.purchase_order_items
    WHERE purchase_order_id = v_po.id
      AND lower(COALESCE(item_status, '')) <> 'cancelled';

    IF v_active_po_items = 0 THEN
      UPDATE public.purchase_orders
      SET status = 'Cancelled',
          cancel_reason = COALESCE(NULLIF(btrim(p_cancel_reason), ''), cancel_reason),
          updated_at = now()
      WHERE id = v_po.id
        AND lower(COALESCE(status, '')) <> 'cancelled';
    END IF;
  END LOOP;

  v_derived_order_status := public.derive_procurement_order_status(v_order.id);
  UPDATE public.procurement_orders
  SET status = COALESCE(v_derived_order_status, status),
      updated_at = now(),
      update_count = update_count + 1
  WHERE id = v_order.id;

  IF v_is_internal THEN
    v_actor_name := public._resolve_actor_name(v_uid, 'NIDO Staff');
  ELSE
    v_actor_name := public._format_client_actor_name(v_uid, v_order.client_name, v_order.requester_name);
  END IF;

  v_event_id := COALESCE(
    NULLIF(btrim(p_event_id), ''),
    'activity_item_cancel_' || v_item.sub_order_id || '_' || extract(epoch from now())::bigint::text
  );

  INSERT INTO public.order_status_history (
    order_id, client_id, event_id, event_type, previous_status, new_status,
    note_text, visibility, actor_user_id, actor_name
  ) VALUES (
    v_order.id,
    v_order.client_id,
    v_event_id,
    'status-change',
    v_prev_status,
    'Cancelled',
    COALESCE(v_item.product_name, 'Item') || ' was cancelled.' || COALESCE(' Reason: ' || NULLIF(btrim(p_cancel_reason), ''), ''),
    'External Note',
    v_uid,
    v_actor_name
  )
  ON CONFLICT (event_id) DO NOTHING;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, sub_order_id,
    entity_type, previous_status, new_status, qty, reason,
    note, actor_id, actor_name, actor_role
  ) VALUES (
    v_order.id, v_item.id, v_item.sub_order_id,
    'procurement_item', v_prev_status, 'Cancelled', v_item.quantity, p_cancel_reason,
    COALESCE(v_item.product_name, 'Item') || ' was cancelled.',
    v_uid, v_actor_name,
    CASE WHEN v_is_internal THEN 'nido_internal' ELSE 'client' END
  );

  RETURN v_item;
END;
$$;
