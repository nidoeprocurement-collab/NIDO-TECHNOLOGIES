-- Migration 20261208000060: Item-level lifecycle columns, structured item_status_history,
-- and atomic update_procurement_order_item_status RPC.

ALTER TABLE public.procurement_order_items
  ADD COLUMN IF NOT EXISTS shipped_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason text NULL,
  ADD COLUMN IF NOT EXISTS carrier text NULL,
  ADD COLUMN IF NOT EXISTS tracking_number text NULL,
  ADD COLUMN IF NOT EXISTS tracking_link text NULL,
  ADD COLUMN IF NOT EXISTS dispatch_notes text NULL,
  ADD COLUMN IF NOT EXISTS serial_numbers text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS dispatched_qty integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivered_qty integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS returned_qty integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'procurement_order_items_qty_non_negative_chk'
  ) THEN
    ALTER TABLE public.procurement_order_items
      ADD CONSTRAINT procurement_order_items_qty_non_negative_chk
      CHECK (dispatched_qty >= 0 AND delivered_qty >= 0 AND returned_qty >= 0);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.item_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NULL REFERENCES public.procurement_orders(id) ON DELETE CASCADE,
  procurement_order_item_id uuid NULL REFERENCES public.procurement_order_items(id) ON DELETE CASCADE,
  purchase_order_id uuid NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  purchase_order_item_id uuid NULL REFERENCES public.purchase_order_items(id) ON DELETE CASCADE,
  sub_order_id text NULL,
  entity_type text NOT NULL CHECK (
    entity_type IN ('procurement_item', 'purchase_order_item', 'dispatch', 'grn', 'return_item', 'stock')
  ),
  previous_status text NULL,
  new_status text NOT NULL,
  qty integer NULL,
  reason text NULL,
  note text NULL,
  actor_id uuid NULL DEFAULT auth.uid(),
  actor_name text NULL,
  actor_role text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_item_status_history_order_created
  ON public.item_status_history(order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_item_status_history_proc_item_created
  ON public.item_status_history(procurement_order_item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_item_status_history_po_item_created
  ON public.item_status_history(purchase_order_item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_item_status_history_sub_order_created
  ON public.item_status_history(sub_order_id, created_at DESC);

ALTER TABLE public.item_status_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS item_status_history_select ON public.item_status_history;
CREATE POLICY item_status_history_select
  ON public.item_status_history
  FOR SELECT
  TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('orders', 'view')
        OR app.has_nido_permission('purchase_orders', 'view')
      )
    )
    OR EXISTS (
      SELECT 1
      FROM public.procurement_orders o
      WHERE o.id = item_status_history.order_id
        AND o.client_id = app.current_client_id()
    )
  );

DROP POLICY IF EXISTS item_status_history_insert ON public.item_status_history;
CREATE POLICY item_status_history_insert
  ON public.item_status_history
  FOR INSERT
  TO authenticated
  WITH CHECK (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('orders', 'edit')
      OR app.has_nido_permission('purchase_orders', 'edit')
    )
  );

CREATE OR REPLACE FUNCTION public.derive_procurement_order_status(p_order_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_total integer;
  v_cancelled integer;
  v_delivered integer;
  v_shipped integer;
  v_processing integer;
BEGIN
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) = 'cancelled'),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('delivered', 'delivered to client', 'completed', 'validated', 'return completed', 'partially returned')),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('shipped', 'partially shipped', 'partially delivered')),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('processing', 'po raised', 'po confirmed', 'vendor processing', 'partially provisioned', 'provisioned', 'return request raised', 'return approved', 'pickup scheduled', 'pickup done'))
  INTO v_total, v_cancelled, v_delivered, v_shipped, v_processing
  FROM public.procurement_order_items
  WHERE order_id = p_order_id;

  IF v_total = 0 THEN
    RETURN NULL;
  END IF;

  IF v_cancelled = v_total THEN
    RETURN 'Cancelled';
  END IF;

  IF v_delivered = (v_total - v_cancelled) AND v_delivered > 0 THEN
    RETURN 'Delivered';
  END IF;

  IF v_delivered > 0 THEN
    RETURN 'Partially Delivered';
  END IF;

  IF v_shipped > 0 THEN
    IF v_shipped = (v_total - v_cancelled) THEN
      RETURN 'Shipped';
    END IF;
    RETURN 'Partially Shipped';
  END IF;

  IF v_processing > 0 THEN
    RETURN 'Processing';
  END IF;

  RETURN NULL;
END;
$$;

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

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;

  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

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
    order_id, kind, previous_status, new_status, note_text, actor_user_id, actor_name, visibility
  ) VALUES (
    p_order_id, 'status-change', v_prev_status, p_new_status,
    COALESCE(NULLIF(btrim(p_note), ''), format('Item %s status updated from %s to %s', p_sub_order_id, v_prev_status, p_new_status)),
    v_uid, v_actor_name, 'Both'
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
