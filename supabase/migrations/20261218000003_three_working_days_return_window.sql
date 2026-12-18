-- Change the item return window from 72 calendar hours to 3 working days (Monday–Friday only, excluding Saturday and Sunday).

CREATE OR REPLACE FUNCTION public.compute_working_days_return_deadline(
  p_delivered_at timestamptz,
  p_working_days integer DEFAULT 3
)
RETURNS timestamptz
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_cursor timestamptz := p_delivered_at;
  v_remaining interval := make_interval(days => GREATEST(1, COALESCE(p_working_days, 3)));
  v_ist timestamp;
  v_isodow integer;
  v_until_eod interval;
  v_step interval;
BEGIN
  IF p_delivered_at IS NULL THEN
    RETURN NULL;
  END IF;

  WHILE v_remaining > interval '0' LOOP
    v_ist := v_cursor AT TIME ZONE 'Asia/Kolkata';
    v_isodow := EXTRACT(ISODOW FROM v_ist)::integer; -- 1=Mon..5=Fri, 6=Sat, 7=Sun
    v_until_eod := (date_trunc('day', v_ist) + interval '1 day') - v_ist;
    IF v_until_eod <= interval '0' THEN
      v_until_eod := interval '1 day';
    END IF;
    v_step := LEAST(v_remaining, v_until_eod);
    IF v_isodow NOT IN (6, 7) THEN
      v_remaining := v_remaining - v_step;
    END IF;
    v_cursor := v_cursor + v_step;
  END LOOP;

  RETURN v_cursor;
END;
$$;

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

    IF v_oi.delivered_at IS NOT NULL AND now() > public.compute_working_days_return_deadline(v_oi.delivered_at, 3) THEN
      RAISE EXCEPTION 'The 3 working days (Mon-Fri) return window has expired for item %', v_sub_order_id USING ERRCODE = 'P0001';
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
