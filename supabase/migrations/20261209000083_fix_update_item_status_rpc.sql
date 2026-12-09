-- Fix update_procurement_order_item_status:
-- 1. Use public._resolve_actor_name(v_uid, 'NIDO Staff') instead of non-existent public.profiles
-- 2. Insert into public.order_status_history using actual columns (client_id, event_type) instead of non-existent kind
-- 3. Use 'External Note' visibility so status changes are visible to both NIDO and Client Portal

CREATE OR REPLACE FUNCTION public.update_procurement_order_item_status(
  p_order_id uuid,
  p_sub_order_id text,
  p_new_status text,
  p_note text DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_carrier text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_tracking_link text DEFAULT NULL,
  p_delivered_at timestamptz DEFAULT NULL,
  p_serial_numbers text[] DEFAULT NULL
)
RETURNS public.procurement_order_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_order public.procurement_orders%ROWTYPE;
  v_item public.procurement_order_items%ROWTYPE;
  v_prev_status text;
  v_actor_name text;
  v_has_draft_po boolean := false;
  v_derived_order_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('orders', 'edit')
    OR app.has_nido_permission('purchase_orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO edit permission required' USING ERRCODE = '42501';
  END IF;

  IF p_new_status IS NULL OR btrim(p_new_status) = '' THEN
    RAISE EXCEPTION 'New status is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id USING ERRCODE = '23503';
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

  IF lower(v_prev_status) = 'cancelled' AND lower(p_new_status) <> 'cancelled' THEN
    RAISE EXCEPTION 'Cannot transition cancelled item % to %', p_sub_order_id, p_new_status USING ERRCODE = 'P0001';
  END IF;

  IF lower(p_new_status) IN ('shipped', 'partially shipped', 'delivered', 'delivered to client', 'completed') THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.purchase_order_items poi
      JOIN public.purchase_orders po ON po.id = poi.purchase_order_id
      WHERE poi.sub_order_id = p_sub_order_id
        AND lower(COALESCE(po.status, '')) = 'draft'
        AND lower(COALESCE(poi.item_status, '')) <> 'cancelled'
    ) INTO v_has_draft_po;

    IF v_has_draft_po THEN
      RAISE EXCEPTION 'Cannot mark item % as % while its Purchase Order is still Draft', p_sub_order_id, p_new_status
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_actor_name := public._resolve_actor_name(v_uid, 'NIDO Staff');

  UPDATE public.procurement_order_items
  SET
    item_status = p_new_status,
    carrier = COALESCE(NULLIF(btrim(p_carrier), ''), carrier),
    tracking_number = COALESCE(NULLIF(btrim(p_tracking_number), ''), tracking_number),
    tracking_link = COALESCE(NULLIF(btrim(p_tracking_link), ''), tracking_link),
    dispatch_notes = COALESCE(NULLIF(btrim(p_note), ''), dispatch_notes),
    serial_numbers = COALESCE(p_serial_numbers, serial_numbers),
    shipped_at = CASE
      WHEN lower(p_new_status) IN ('shipped', 'partially shipped') THEN COALESCE(shipped_at, now())
      ELSE shipped_at
    END,
    delivered_at = CASE
      WHEN lower(p_new_status) IN ('delivered', 'delivered to client', 'completed') THEN COALESCE(p_delivered_at, delivered_at, now())
      ELSE delivered_at
    END,
    dispatched_qty = CASE
      WHEN lower(p_new_status) = 'shipped' THEN GREATEST(dispatched_qty, quantity)
      ELSE dispatched_qty
    END,
    delivered_qty = CASE
      WHEN lower(p_new_status) IN ('delivered', 'delivered to client', 'completed') THEN GREATEST(delivered_qty, quantity)
      ELSE delivered_qty
    END,
    cancelled_at = CASE
      WHEN lower(p_new_status) = 'cancelled' THEN COALESCE(cancelled_at, now())
      ELSE cancelled_at
    END,
    cancel_reason = CASE
      WHEN lower(p_new_status) = 'cancelled' THEN COALESCE(NULLIF(btrim(p_reason), ''), cancel_reason)
      ELSE cancel_reason
    END
  WHERE id = v_item.id
  RETURNING * INTO v_item;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, sub_order_id, entity_type,
    previous_status, new_status, qty, reason, note, actor_id, actor_name, actor_role
  ) VALUES (
    p_order_id, v_item.id, p_sub_order_id, 'procurement_item',
    v_prev_status, p_new_status, v_item.quantity, p_reason, p_note, v_uid, v_actor_name, 'nido_internal'
  );

  INSERT INTO public.order_status_history (
    order_id, client_id, event_type, previous_status, new_status, note_text, actor_user_id, actor_name, visibility
  ) VALUES (
    p_order_id,
    v_order.client_id,
    'status-change',
    v_prev_status,
    p_new_status,
    COALESCE(NULLIF(btrim(p_note), ''), format('%s status changed from %s to %s.', COALESCE(NULLIF(btrim(v_item.product_name), ''), p_sub_order_id), v_prev_status, p_new_status)),
    v_uid,
    v_actor_name,
    'External Note'
  );

  v_derived_order_status := public.derive_procurement_order_status(p_order_id);
  IF v_derived_order_status IS NOT NULL AND v_derived_order_status IS DISTINCT FROM v_order.status THEN
    UPDATE public.procurement_orders
    SET status = v_derived_order_status, updated_at = now()
    WHERE id = p_order_id;
  END IF;

  RETURN v_item;
END;
$$;

REVOKE ALL ON FUNCTION public.update_procurement_order_item_status(uuid, text, text, text, text, text, text, text, timestamptz, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_procurement_order_item_status(uuid, text, text, text, text, text, text, text, timestamptz, text[]) TO authenticated;
