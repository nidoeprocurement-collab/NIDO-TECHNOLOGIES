-- Migration 20261208000063: Return management tables, 72-hour physical-only eligibility,
-- approval/pickup/inspection RPCs, controlled stock disposition, and credit note linkage.

CREATE TABLE IF NOT EXISTS public.return_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_number text NOT NULL UNIQUE,
  order_id uuid NOT NULL REFERENCES public.procurement_orders(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL REFERENCES public.client_organizations(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'Requested' CHECK (
    status IN (
      'Requested', 'Approved', 'Rejected', 'Pickup Scheduled',
      'Pickup Completed', 'Inspecting', 'Completed', 'Cancelled'
    )
  ),
  request_reason text NOT NULL,
  request_notes text NULL,
  requested_by uuid NULL DEFAULT auth.uid(),
  requested_by_name text NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid NULL,
  reviewed_by_name text NULL,
  reviewed_at timestamptz NULL,
  review_notes text NULL,
  pickup_scheduled_at timestamptz NULL,
  pickup_carrier text NULL,
  pickup_tracking_number text NULL,
  pickup_completed_at timestamptz NULL,
  completed_at timestamptz NULL,
  credit_note_id uuid NULL REFERENCES public.credit_notes(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.return_request_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_request_id uuid NOT NULL REFERENCES public.return_requests(id) ON DELETE CASCADE,
  procurement_order_item_id uuid NOT NULL REFERENCES public.procurement_order_items(id) ON DELETE RESTRICT,
  purchase_order_item_id uuid NULL REFERENCES public.purchase_order_items(id) ON DELETE SET NULL,
  sub_order_id text NOT NULL,
  master_catalogue_item_id uuid NULL REFERENCES public.master_catalogue_items(id) ON DELETE RESTRICT,
  product_name text NOT NULL,
  requested_qty integer NOT NULL CHECK (requested_qty > 0),
  approved_qty integer NOT NULL DEFAULT 0 CHECK (approved_qty >= 0),
  received_qty integer NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  accepted_resellable_qty integer NOT NULL DEFAULT 0 CHECK (accepted_resellable_qty >= 0),
  damaged_qty integer NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  rejected_qty integer NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  unit_price numeric(12, 2) NOT NULL DEFAULT 0,
  line_credit_amount numeric(12, 2) NOT NULL DEFAULT 0,
  reason text NOT NULL,
  condition_notes text NULL,
  item_status text NOT NULL DEFAULT 'Requested' CHECK (
    item_status IN (
      'Requested', 'Approved', 'Rejected', 'Pickup Scheduled',
      'Pickup Completed', 'Inspected', 'Credited', 'Cancelled'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.return_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_request_id uuid NOT NULL REFERENCES public.return_requests(id) ON DELETE CASCADE,
  return_request_item_id uuid NULL REFERENCES public.return_request_items(id) ON DELETE CASCADE,
  previous_status text NULL,
  new_status text NOT NULL,
  note text NULL,
  actor_id uuid NULL DEFAULT auth.uid(),
  actor_name text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.return_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_receipt_number text NOT NULL UNIQUE,
  return_request_id uuid NOT NULL REFERENCES public.return_requests(id) ON DELETE RESTRICT,
  received_by uuid NULL DEFAULT auth.uid(),
  received_by_name text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  inspection_summary text NULL,
  restocked_total_qty integer NOT NULL DEFAULT 0,
  damaged_total_qty integer NOT NULL DEFAULT 0,
  rejected_total_qty integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_return_requests_order ON public.return_requests(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_return_requests_client ON public.return_requests(client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_return_request_items_req ON public.return_request_items(return_request_id);
CREATE INDEX IF NOT EXISTS idx_return_request_items_sub_order ON public.return_request_items(sub_order_id);
CREATE INDEX IF NOT EXISTS idx_return_status_history_req ON public.return_status_history(return_request_id, created_at DESC);

ALTER TABLE public.return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_request_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS return_requests_select ON public.return_requests;
CREATE POLICY return_requests_select
  ON public.return_requests FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND app.has_nido_permission('orders', 'view'))
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS return_request_items_select ON public.return_request_items;
CREATE POLICY return_request_items_select
  ON public.return_request_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.return_requests rr
      WHERE rr.id = return_request_items.return_request_id
        AND (
          (app.is_nido_internal() AND app.has_nido_permission('orders', 'view'))
          OR rr.client_id = app.current_client_id()
        )
    )
  );

DROP POLICY IF EXISTS return_status_history_select ON public.return_status_history;
CREATE POLICY return_status_history_select
  ON public.return_status_history FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.return_requests rr
      WHERE rr.id = return_status_history.return_request_id
        AND (
          (app.is_nido_internal() AND app.has_nido_permission('orders', 'view'))
          OR rr.client_id = app.current_client_id()
        )
    )
  );

DROP POLICY IF EXISTS return_receipts_select ON public.return_receipts;
CREATE POLICY return_receipts_select
  ON public.return_receipts FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.return_requests rr
      WHERE rr.id = return_receipts.return_request_id
        AND (
          (app.is_nido_internal() AND app.has_nido_permission('orders', 'view'))
          OR rr.client_id = app.current_client_id()
        )
    )
  );

-- 1. Client or NIDO raises an item return request (enforces physical-only & 72-hour window)
CREATE OR REPLACE FUNCTION public.request_item_return(
  p_order_id uuid,
  p_items jsonb,
  p_reason text,
  p_notes text DEFAULT NULL
)
RETURNS public.return_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_order public.procurement_orders%ROWTYPE;
  v_ret_num text;
  v_rr public.return_requests%ROWTYPE;
  v_elem jsonb;
  v_sub_order_id text;
  v_req_qty integer;
  v_item_reason text;
  v_oi public.procurement_order_items%ROWTYPE;
  v_is_digital boolean := false;
  v_delivered_limit integer;
  v_existing_active_qty integer;
  v_poi_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one return item is required' USING ERRCODE = '22023';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'Return reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id USING ERRCODE = '23503';
  END IF;

  IF NOT (
    (app.is_nido_internal() AND app.has_nido_permission('orders', 'edit'))
    OR v_order.client_id = app.current_client_id()
  ) THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to raise a return on this order' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'User')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'User');

  v_ret_num := public.allocate_document_number('RET', NULL);

  INSERT INTO public.return_requests (
    return_number, order_id, client_id, status, request_reason, request_notes,
    requested_by, requested_by_name
  ) VALUES (
    v_ret_num, v_order.id, v_order.client_id, 'Requested', btrim(p_reason), p_notes,
    v_uid, v_actor_name
  )
  RETURNING * INTO v_rr;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_sub_order_id := NULLIF(btrim(v_elem ->> 'sub_order_id'), '');
    v_req_qty := COALESCE((v_elem ->> 'requested_qty')::integer, 0);
    v_item_reason := COALESCE(NULLIF(btrim(v_elem ->> 'reason'), ''), btrim(p_reason));

    IF v_sub_order_id IS NULL OR v_req_qty <= 0 THEN
      RAISE EXCEPTION 'Invalid return item entry: sub_order_id and positive requested_qty required' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_oi
    FROM public.procurement_order_items
    WHERE order_id = v_order.id
      AND sub_order_id = v_sub_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Order item % not found in order %', v_sub_order_id, v_order.order_number USING ERRCODE = '23503';
    END IF;

    v_is_digital := false;
    IF v_oi.master_catalogue_item_id IS NOT NULL THEN
      SELECT (lower(COALESCE(product_type, 'physical')) = 'digital')
      INTO v_is_digital
      FROM public.master_catalogue_items
      WHERE id = v_oi.master_catalogue_item_id;
    END IF;

    IF COALESCE(v_is_digital, false) THEN
      RAISE EXCEPTION 'Digital product % is not eligible for return', v_oi.product_name USING ERRCODE = 'P0001';
    END IF;

    IF v_oi.delivered_at IS NULL THEN
      RAISE EXCEPTION 'Item % has not been delivered yet and cannot be returned', v_sub_order_id USING ERRCODE = 'P0001';
    END IF;

    IF now() > (v_oi.delivered_at + interval '72 hours') THEN
      RAISE EXCEPTION '72-hour return window has expired for item % (delivered at %)', v_sub_order_id, v_oi.delivered_at
        USING ERRCODE = 'P0001';
    END IF;

    v_delivered_limit := GREATEST(COALESCE(v_oi.delivered_qty, 0), COALESCE(v_oi.quantity, 0));

    SELECT COALESCE(SUM(rri.requested_qty), 0)
    INTO v_existing_active_qty
    FROM public.return_request_items rri
    JOIN public.return_requests rr ON rr.id = rri.return_request_id
    WHERE rri.procurement_order_item_id = v_oi.id
      AND rr.status NOT IN ('Rejected', 'Cancelled');

    IF (v_existing_active_qty + v_req_qty) > v_delivered_limit THEN
      RAISE EXCEPTION 'Return quantity (% + % = %) exceeds delivered quantity (%) for item %',
        v_existing_active_qty, v_req_qty, (v_existing_active_qty + v_req_qty), v_delivered_limit, v_sub_order_id
        USING ERRCODE = 'P0001';
    END IF;

    SELECT id INTO v_poi_id
    FROM public.purchase_order_items
    WHERE order_item_id = v_oi.id
       OR sub_order_id = v_oi.sub_order_id
    ORDER BY created_at DESC
    LIMIT 1;

    INSERT INTO public.return_request_items (
      return_request_id, procurement_order_item_id, purchase_order_item_id, sub_order_id,
      master_catalogue_item_id, product_name, requested_qty, unit_price, reason,
      condition_notes, item_status
    ) VALUES (
      v_rr.id, v_oi.id, v_poi_id, v_oi.sub_order_id,
      v_oi.master_catalogue_item_id, v_oi.product_name, v_req_qty, COALESCE(v_oi.unit_price, 0),
      v_item_reason, v_elem ->> 'condition_notes', 'Requested'
    );

    UPDATE public.procurement_order_items
    SET item_status = 'Return Request Raised'
    WHERE id = v_oi.id;

    INSERT INTO public.item_status_history (
      order_id, procurement_order_item_id, purchase_order_item_id, sub_order_id,
      entity_type, previous_status, new_status, qty, reason, note,
      actor_id, actor_name, actor_role, metadata
    ) VALUES (
      v_order.id, v_oi.id, v_poi_id, v_oi.sub_order_id,
      'return_item', v_oi.item_status, 'Return Request Raised', v_req_qty, v_item_reason, p_notes,
      v_uid, v_actor_name, CASE WHEN app.is_nido_internal() THEN 'nido_internal' ELSE 'client' END,
      jsonb_build_object('return_request_id', v_rr.id, 'return_number', v_ret_num)
    );
  END LOOP;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, NULL, 'Requested', COALESCE(p_notes, p_reason), v_uid, v_actor_name
  );

  RETURN v_rr;
END;
$$;

-- 2. NIDO approves or rejects return request
CREATE OR REPLACE FUNCTION public.review_return_request(
  p_return_request_id uuid,
  p_decision text,
  p_review_notes text DEFAULT NULL,
  p_approved_items jsonb DEFAULT NULL
)
RETURNS public.return_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_rr public.return_requests%ROWTYPE;
  v_rri public.return_request_items%ROWTYPE;
  v_next_item_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT app.has_nido_permission('orders', 'edit') THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO orders edit permission required' USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('Approved', 'Rejected') THEN
    RAISE EXCEPTION 'Decision must be Approved or Rejected' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_rr
  FROM public.return_requests
  WHERE id = p_return_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return request % not found', p_return_request_id USING ERRCODE = '23503';
  END IF;

  IF v_rr.status <> 'Requested' THEN
    RAISE EXCEPTION 'Return request % is already in status %', v_rr.return_number, v_rr.status USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  UPDATE public.return_requests
  SET
    status = p_decision,
    reviewed_by = v_uid,
    reviewed_by_name = v_actor_name,
    reviewed_at = now(),
    review_notes = p_review_notes,
    updated_at = now()
  WHERE id = v_rr.id
  RETURNING * INTO v_rr;

  v_next_item_status := CASE WHEN p_decision = 'Approved' THEN 'Return Approved' ELSE 'Delivered' END;

  FOR v_rri IN
    SELECT * FROM public.return_request_items WHERE return_request_id = v_rr.id FOR UPDATE
  LOOP
    UPDATE public.return_request_items
    SET
      approved_qty = CASE WHEN p_decision = 'Approved' THEN requested_qty ELSE 0 END,
      item_status = p_decision,
      updated_at = now()
    WHERE id = v_rri.id;

    UPDATE public.procurement_order_items
    SET item_status = v_next_item_status
    WHERE id = v_rri.procurement_order_item_id;

    INSERT INTO public.item_status_history (
      order_id, procurement_order_item_id, purchase_order_item_id, sub_order_id,
      entity_type, previous_status, new_status, qty, note, actor_id, actor_name, actor_role
    ) VALUES (
      v_rr.order_id, v_rri.procurement_order_item_id, v_rri.purchase_order_item_id, v_rri.sub_order_id,
      'return_item', 'Return Request Raised', v_next_item_status, v_rri.requested_qty,
      p_review_notes, v_uid, v_actor_name, 'nido_internal'
    );
  END LOOP;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, 'Requested', p_decision, p_review_notes, v_uid, v_actor_name
  );

  RETURN v_rr;
END;
$$;

-- 3. Schedule return pickup
CREATE OR REPLACE FUNCTION public.schedule_return_pickup(
  p_return_request_id uuid,
  p_pickup_scheduled_at timestamptz DEFAULT now(),
  p_pickup_carrier text DEFAULT NULL,
  p_pickup_tracking_number text DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS public.return_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_rr public.return_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT app.has_nido_permission('orders', 'edit') THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO orders edit permission required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rr
  FROM public.return_requests
  WHERE id = p_return_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return request % not found', p_return_request_id USING ERRCODE = '23503';
  END IF;

  IF v_rr.status NOT IN ('Approved', 'Requested') THEN
    RAISE EXCEPTION 'Cannot schedule pickup when return status is %', v_rr.status USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  UPDATE public.return_requests
  SET
    status = 'Pickup Scheduled',
    pickup_scheduled_at = COALESCE(p_pickup_scheduled_at, now()),
    pickup_carrier = COALESCE(NULLIF(btrim(p_pickup_carrier), ''), pickup_carrier),
    pickup_tracking_number = COALESCE(NULLIF(btrim(p_pickup_tracking_number), ''), pickup_tracking_number),
    updated_at = now()
  WHERE id = v_rr.id
  RETURNING * INTO v_rr;

  UPDATE public.return_request_items
  SET
    approved_qty = GREATEST(approved_qty, requested_qty),
    item_status = 'Pickup Scheduled',
    updated_at = now()
  WHERE return_request_id = v_rr.id;

  UPDATE public.procurement_order_items poi
  SET item_status = 'Pickup Scheduled'
  FROM public.return_request_items rri
  WHERE rri.return_request_id = v_rr.id
    AND poi.id = rri.procurement_order_item_id;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, v_rr.status, 'Pickup Scheduled', p_note, v_uid, v_actor_name
  );

  RETURN v_rr;
END;
$$;

-- 4. Complete return pickup
CREATE OR REPLACE FUNCTION public.complete_return_pickup(
  p_return_request_id uuid,
  p_note text DEFAULT NULL
)
RETURNS public.return_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_rr public.return_requests%ROWTYPE;
  v_prev_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT app.has_nido_permission('orders', 'edit') THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO orders edit permission required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rr
  FROM public.return_requests
  WHERE id = p_return_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return request % not found', p_return_request_id USING ERRCODE = '23503';
  END IF;

  IF v_rr.status <> 'Pickup Scheduled' THEN
    RAISE EXCEPTION 'Cannot complete pickup when return status is %', v_rr.status USING ERRCODE = 'P0001';
  END IF;

  v_prev_status := v_rr.status;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Staff')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Staff');

  UPDATE public.return_requests
  SET
    status = 'Pickup Completed',
    pickup_completed_at = now(),
    updated_at = now()
  WHERE id = v_rr.id
  RETURNING * INTO v_rr;

  UPDATE public.return_request_items
  SET item_status = 'Pickup Completed', updated_at = now()
  WHERE return_request_id = v_rr.id;

  UPDATE public.procurement_order_items poi
  SET item_status = 'Pickup Done'
  FROM public.return_request_items rri
  WHERE rri.return_request_id = v_rr.id
    AND poi.id = rri.procurement_order_item_id;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, v_prev_status, 'Pickup Completed', p_note, v_uid, v_actor_name
  );

  RETURN v_rr;
END;
$$;

-- 5. Receive & inspect returned items, restock resellable qty, block damaged restock, issue credit note
CREATE OR REPLACE FUNCTION public.receive_and_inspect_return(
  p_return_request_id uuid,
  p_received_by_name text,
  p_items jsonb,
  p_inspection_summary text DEFAULT NULL,
  p_create_credit_note boolean DEFAULT true
)
RETURNS public.return_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_rr public.return_requests%ROWTYPE;
  v_receipt_num text;
  v_receipt public.return_receipts%ROWTYPE;
  v_elem jsonb;
  v_rri public.return_request_items%ROWTYPE;
  v_oi public.procurement_order_items%ROWTYPE;
  v_poi public.purchase_order_items%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_received integer;
  v_resellable integer;
  v_damaged integer;
  v_rejected integer;
  v_restocked_total integer := 0;
  v_damaged_total integer := 0;
  v_rejected_total integer := 0;
  v_credit_total numeric(12, 2) := 0;
  v_cn_num text;
  v_cn_id uuid;
  v_client_name text;
  v_order_num text;
  v_prev_stock integer;
  v_new_stock integer;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT app.has_nido_permission('orders', 'edit') THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO orders edit permission required' USING ERRCODE = '42501';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Inspection items are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_rr
  FROM public.return_requests
  WHERE id = p_return_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return request % not found', p_return_request_id USING ERRCODE = '23503';
  END IF;

  IF v_rr.status NOT IN ('Pickup Completed', 'Inspecting', 'Approved') THEN
    RAISE EXCEPTION 'Cannot receive return items when return status is %', v_rr.status USING ERRCODE = 'P0001';
  END IF;

  v_actor_name := COALESCE(NULLIF(btrim(p_received_by_name), ''), 'Warehouse Team');
  v_receipt_num := public.allocate_document_number('RRC', NULL);

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_rri
    FROM public.return_request_items
    WHERE return_request_id = v_rr.id
      AND (
        id = NULLIF(v_elem ->> 'return_request_item_id', '')::uuid
        OR sub_order_id = NULLIF(btrim(v_elem ->> 'sub_order_id'), '')
      )
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Return item not found on return request %', v_rr.return_number USING ERRCODE = '23503';
    END IF;

    v_received := COALESCE((v_elem ->> 'received_qty')::integer, 0);
    v_resellable := COALESCE((v_elem ->> 'accepted_resellable_qty')::integer, 0);
    v_damaged := COALESCE((v_elem ->> 'damaged_qty')::integer, 0);
    v_rejected := COALESCE((v_elem ->> 'rejected_qty')::integer, 0);

    IF v_received <= 0 OR (v_resellable + v_damaged + v_rejected) <> v_received THEN
      RAISE EXCEPTION 'Inspection quantities for % must sum to received_qty (%)', v_rri.sub_order_id, v_received
        USING ERRCODE = '22023';
    END IF;

    IF v_rri.approved_qty > 0 AND v_received > v_rri.approved_qty THEN
      RAISE EXCEPTION 'Received quantity (%) exceeds approved quantity (%) for %',
        v_received, v_rri.approved_qty, v_rri.sub_order_id USING ERRCODE = 'P0001';
    END IF;

    v_restocked_total := v_restocked_total + v_resellable;
    v_damaged_total := v_damaged_total + v_damaged;
    v_rejected_total := v_rejected_total + v_rejected;

    -- Credit covers accepted resellable + damaged-in-transit items (not rejected items)
    v_credit_total := v_credit_total + ((v_resellable + v_damaged) * COALESCE(v_rri.unit_price, 0));

    UPDATE public.return_request_items
    SET
      received_qty = v_received,
      accepted_resellable_qty = v_resellable,
      damaged_qty = v_damaged,
      rejected_qty = v_rejected,
      line_credit_amount = ((v_resellable + v_damaged) * COALESCE(v_rri.unit_price, 0)),
      condition_notes = COALESCE(NULLIF(btrim(v_elem ->> 'condition_notes'), ''), condition_notes),
      item_status = 'Inspected',
      updated_at = now()
    WHERE id = v_rri.id;

    -- Controlled stock disposition: ONLY resellable qty increments vendor_products.physical_stock
    IF v_resellable > 0 AND v_rri.purchase_order_item_id IS NOT NULL THEN
      SELECT * INTO v_poi FROM public.purchase_order_items WHERE id = v_rri.purchase_order_item_id;
      IF FOUND THEN
        SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_poi.purchase_order_id;
        IF FOUND THEN
          SELECT * INTO v_vp
          FROM public.vendor_products
          WHERE vendor_id = v_po.vendor_id
            AND master_catalogue_item_id = v_rri.master_catalogue_item_id
          FOR UPDATE;

          IF FOUND THEN
            v_prev_stock := COALESCE(v_vp.physical_stock, 0);
            v_new_stock := v_prev_stock + v_resellable;
            UPDATE public.vendor_products
            SET physical_stock = v_new_stock, updated_at = now()
            WHERE id = v_vp.id;

            INSERT INTO public.inventory_transactions (
              transaction_reference, idempotency_key, transaction_type,
              master_catalogue_item_id, master_product_code, product_name,
              vendor_id, client_id, purchase_order_id, purchase_order_item_id,
              field, quantity, previous_quantity, new_quantity, performed_by, reason
            ) VALUES (
              'TXN-RET-' || replace(v_rri.id::text, '-', ''),
              'return_restock_' || v_rri.id::text,
              'Return Restocked',
              v_rri.master_catalogue_item_id,
              COALESCE(v_poi.product_code, v_poi.sku, ''),
              v_rri.product_name,
              v_po.vendor_id,
              v_rr.client_id,
              v_po.id,
              v_poi.id,
              'physicalStock',
              v_resellable,
              v_prev_stock,
              v_new_stock,
              v_actor_name,
              format('Resellable return restocked via %s', v_receipt_num)
            )
            ON CONFLICT (idempotency_key) DO NOTHING;
          END IF;
        END IF;
      END IF;
    END IF;

    SELECT * INTO v_oi
    FROM public.procurement_order_items
    WHERE id = v_rri.procurement_order_item_id
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.procurement_order_items
      SET
        returned_qty = LEAST(quantity, COALESCE(returned_qty, 0) + v_resellable + v_damaged),
        item_status = CASE
          WHEN (COALESCE(returned_qty, 0) + v_resellable + v_damaged) >= quantity THEN 'Return Completed'
          ELSE 'Partially Returned'
        END
      WHERE id = v_oi.id;
    END IF;

    INSERT INTO public.item_status_history (
      order_id, procurement_order_item_id, purchase_order_item_id, sub_order_id,
      entity_type, previous_status, new_status, qty, note, actor_id, actor_name, actor_role, metadata
    ) VALUES (
      v_rr.order_id, v_rri.procurement_order_item_id, v_rri.purchase_order_item_id, v_rri.sub_order_id,
      'return_item', 'Pickup Done', 'Return Completed', v_received,
      COALESCE(p_inspection_summary, format('Inspected: %s resellable, %s damaged, %s rejected', v_resellable, v_damaged, v_rejected)),
      v_uid, v_actor_name, 'nido_internal',
      jsonb_build_object(
        'return_receipt_number', v_receipt_num,
        'resellable_qty', v_resellable,
        'damaged_qty', v_damaged,
        'rejected_qty', v_rejected
      )
    );
  END LOOP;

  IF p_create_credit_note AND v_credit_total > 0 AND v_rr.credit_note_id IS NULL THEN
    SELECT company_name INTO v_client_name FROM public.client_organizations WHERE id = v_rr.client_id;
    SELECT order_number INTO v_order_num FROM public.procurement_orders WHERE id = v_rr.order_id;
    v_cn_num := public.allocate_document_number('CN', NULL);

    INSERT INTO public.credit_notes (
      credit_note_number, party_type, client_id, party_name, source_document_number,
      reason, taxable_value, gst_amount, total_amount, status, remarks, created_by
    ) VALUES (
      v_cn_num, 'client', v_rr.client_id, COALESCE(v_client_name, 'Client'),
      COALESCE(v_order_num, v_rr.return_number),
      'Sales Return', v_credit_total, 0, v_credit_total, 'Issued',
      format('Auto-generated from Return %s (%s)', v_rr.return_number, v_receipt_num),
      v_uid
    )
    RETURNING id INTO v_cn_id;

    UPDATE public.return_request_items
    SET item_status = 'Credited', updated_at = now()
    WHERE return_request_id = v_rr.id
      AND line_credit_amount > 0;
  END IF;

  INSERT INTO public.return_receipts (
    return_receipt_number, return_request_id, received_by, received_by_name,
    inspection_summary, restocked_total_qty, damaged_total_qty, rejected_total_qty
  ) VALUES (
    v_receipt_num, v_rr.id, v_uid, v_actor_name,
    p_inspection_summary, v_restocked_total, v_damaged_total, v_rejected_total
  )
  RETURNING * INTO v_receipt;

  UPDATE public.return_requests
  SET
    status = 'Completed',
    completed_at = now(),
    credit_note_id = COALESCE(v_cn_id, credit_note_id),
    updated_at = now()
  WHERE id = v_rr.id;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, v_rr.status, 'Completed',
    COALESCE(p_inspection_summary, format('Receipt %s completed', v_receipt_num)),
    v_uid, v_actor_name
  );

  RETURN v_receipt;
END;
$$;

REVOKE ALL ON FUNCTION public.request_item_return(uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_item_return(uuid, jsonb, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.review_return_request(uuid, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_return_request(uuid, text, text, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.schedule_return_pickup(uuid, timestamptz, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.schedule_return_pickup(uuid, timestamptz, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.complete_return_pickup(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_return_pickup(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.receive_and_inspect_return(uuid, text, jsonb, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.receive_and_inspect_return(uuid, text, jsonb, text, boolean) TO authenticated;
