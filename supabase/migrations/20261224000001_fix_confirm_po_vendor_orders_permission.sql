-- Allow internal users with vendor-order permissions (platform_vendors_orders, vendors,
-- platform_transactions_purchase_orders) to confirm POs via raise_purchase_order_and_consume_stock.

CREATE OR REPLACE FUNCTION public.raise_purchase_order_and_consume_stock(p_po_number text)
RETURNS public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po public.purchase_orders%ROWTYPE;
  v_line public.purchase_order_items%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_is_digital boolean;
  v_prev_phys integer;
  v_prev_res integer;
  v_new_phys integer;
  v_new_res integer;
  v_actor_name text;
  v_resolved_order_item_id uuid;
  v_target_line_status text;
  v_derived_order_status text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('purchase_orders', 'edit')
    OR app.has_nido_permission('platform_vendors_orders', 'edit')
    OR app.has_nido_permission('platform_vendors_orders', 'approve')
    OR app.has_nido_permission('platform_transactions_purchase_orders', 'edit')
    OR app.has_nido_permission('vendors', 'edit')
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

  IF v_po.status <> 'Draft' AND COALESCE(v_po.stock_consumed, false) = true THEN
    RETURN v_po;
  END IF;

  v_actor_name := public._resolve_actor_name(v_uid, 'NIDO Staff');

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
    IF NOT COALESCE(v_is_digital, false) THEN
      v_is_digital := lower(COALESCE(v_line.product_type, '')) = 'digital';
    END IF;

    v_resolved_order_item_id := v_line.order_item_id;
    IF v_resolved_order_item_id IS NULL AND v_po.order_id IS NOT NULL AND NULLIF(btrim(COALESCE(v_line.sub_order_id, '')), '') IS NOT NULL THEN
      SELECT oi.id
      INTO v_resolved_order_item_id
      FROM public.procurement_order_items oi
      WHERE oi.order_id = v_po.order_id
        AND oi.sub_order_id = v_line.sub_order_id
      LIMIT 1;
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

      IF v_resolved_order_item_id IS NOT NULL THEN
        UPDATE public.stock_reservations sr
        SET status = 'consumed', updated_at = now()
        FROM public.procurement_order_items oi
        WHERE oi.id = v_resolved_order_item_id
          AND sr.id = oi.stock_reservation_id
          AND sr.status IN ('active', 'ordered');
      END IF;
    END IF;

    v_target_line_status := CASE WHEN COALESCE(v_is_digital, false) THEN 'Provisioning' ELSE 'Processing' END;

    UPDATE public.purchase_order_items
    SET item_status = v_target_line_status,
        order_item_id = COALESCE(order_item_id, v_resolved_order_item_id),
        updated_at = now()
    WHERE id = v_line.id;

    IF v_resolved_order_item_id IS NOT NULL THEN
      UPDATE public.procurement_order_items
      SET item_status = v_target_line_status
      WHERE id = v_resolved_order_item_id
        AND lower(COALESCE(item_status, '')) IN ('pending', 'confirmed', '');

      INSERT INTO public.item_status_history (
        order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
        sub_order_id, entity_type, previous_status, new_status, qty, note,
        actor_id, actor_name, actor_role
      ) VALUES (
        v_po.order_id, v_resolved_order_item_id, v_po.id, v_line.id,
        v_line.sub_order_id, 'procurement_item', 'Pending', v_target_line_status, v_line.qty,
        format('PO %s confirmed; item moved to %s', v_po.po_number, v_target_line_status),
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

  IF v_po.order_id IS NOT NULL THEN
    v_derived_order_status := public.derive_procurement_order_status(v_po.order_id);
    UPDATE public.procurement_orders
    SET status = COALESCE(v_derived_order_status, 'Processing'),
        updated_at = now()
    WHERE id = v_po.order_id
      AND lower(COALESCE(status, '')) = 'pending';
  END IF;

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
