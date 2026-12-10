-- Fix return workflow RPCs (remove non-existent public.profiles references),
-- use 'Return Request Accepted' when NIDO accepts a return request,
-- log order_status_history entries, and notify NIDO internal users when a client raises a return request.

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
  v_recipient_uid uuid;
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

  v_actor_name := public._resolve_actor_name(v_uid, 'User');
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

    IF v_oi.delivered_at IS NULL AND lower(COALESCE(v_oi.item_status, '')) <> 'delivered' THEN
      RAISE EXCEPTION 'Item % has not been delivered yet and cannot be returned', v_sub_order_id USING ERRCODE = 'P0001';
    END IF;

    IF v_oi.delivered_at IS NOT NULL AND now() > (v_oi.delivered_at + interval '72 hours') THEN
      RAISE EXCEPTION 'The 72-hour return window has expired for item %', v_sub_order_id USING ERRCODE = 'P0001';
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

    INSERT INTO public.order_status_history (
      order_id, client_id, event_type, previous_status, new_status, note_text, actor_user_id, actor_name, visibility
    ) VALUES (
      v_order.id,
      v_order.client_id,
      'status-change',
      v_oi.item_status,
      'Return Request Raised',
      format('Return Request Raised (%s) for %s. Reason: %s', v_ret_num, COALESCE(NULLIF(btrim(v_oi.product_name), ''), v_oi.sub_order_id), v_item_reason),
      v_uid,
      v_actor_name,
      'External Note'
    );
  END LOOP;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, NULL, 'Requested', COALESCE(p_notes, p_reason), v_uid, v_actor_name
  );

  -- Notify assigned NIDO user and active NIDO order managers
  FOR v_recipient_uid IN
    SELECT DISTINCT recipient_uid FROM (
      SELECT v_order.assigned_user_id AS recipient_uid
      WHERE v_order.assigned_user_id IS NOT NULL
      UNION ALL
      SELECT nu.auth_user_id AS recipient_uid
      FROM public.nido_users nu
      LEFT JOIN public.nido_roles nr ON nr.id = nu.role_id
      WHERE nu.deactivated_at IS NULL
        AND nu.auth_user_id IS NOT NULL
        AND (
          COALESCE(nr.is_system_owner, false) = true
          OR COALESCE((nr.permissions -> 'orders' ->> 'edit')::boolean, false) = true
        )
    ) recipients
    WHERE recipient_uid IS NOT NULL
      AND recipient_uid <> v_uid
  LOOP
    INSERT INTO public.notifications (
      dedupe_key, recipient_user_id, client_id, title, description,
      notification_type, module, entity_reference, priority, action_link
    ) VALUES (
      format('return-request:%s:%s', v_rr.id, v_recipient_uid),
      v_recipient_uid,
      v_order.client_id,
      format('Return Request Raised (%s)', v_ret_num),
      format('%s raised a return request for order %s. Reason: %s', v_actor_name, v_order.order_number, btrim(p_reason)),
      'warning',
      'orders',
      v_order.order_number,
      'high',
      format('/orders/%s', v_order.order_number)
    )
    ON CONFLICT (dedupe_key) DO NOTHING;
  END LOOP;

  RETURN v_rr;
END;
$$;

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
  v_order public.procurement_orders%ROWTYPE;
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

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE id = v_rr.order_id;

  v_actor_name := public._resolve_actor_name(v_uid, 'NIDO Staff');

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

  v_next_item_status := CASE WHEN p_decision = 'Approved' THEN 'Return Request Accepted' ELSE 'Delivered' END;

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

    INSERT INTO public.order_status_history (
      order_id, client_id, event_type, previous_status, new_status, note_text, actor_user_id, actor_name, visibility
    ) VALUES (
      v_rr.order_id,
      v_rr.client_id,
      'status-change',
      'Return Request Raised',
      v_next_item_status,
      format('%s status changed from Delivered to %s.', COALESCE(NULLIF(btrim(v_rri.product_name), ''), v_rri.sub_order_id), v_next_item_status),
      v_uid,
      v_actor_name,
      'External Note'
    );
  END LOOP;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, 'Requested', p_decision, p_review_notes, v_uid, v_actor_name
  );

  IF v_order.requester_user_id IS NOT NULL AND v_order.requester_user_id <> v_uid THEN
    INSERT INTO public.notifications (
      dedupe_key, recipient_user_id, client_id, title, description,
      notification_type, module, entity_reference, priority, action_link
    ) VALUES (
      format('return-review:%s:%s', v_rr.id, v_order.requester_user_id),
      v_order.requester_user_id,
      v_rr.client_id,
      format('Return Request %s (%s)', CASE WHEN p_decision = 'Approved' THEN 'Accepted' ELSE 'Rejected' END, v_rr.return_number),
      format('Your return request %s for order %s has been %s.', v_rr.return_number, COALESCE(v_order.order_number, ''), CASE WHEN p_decision = 'Approved' THEN 'accepted' ELSE 'rejected' END),
      CASE WHEN p_decision = 'Approved' THEN 'info' ELSE 'warning' END,
      'orders',
      v_order.order_number,
      'normal',
      format('/portal/orders/%s', COALESCE(v_order.order_number, ''))
    )
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;

  RETURN v_rr;
END;
$$;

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

  v_actor_name := public._resolve_actor_name(v_uid, 'NIDO Staff');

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
  v_actor_name := public._resolve_actor_name(v_uid, 'NIDO Staff');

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
