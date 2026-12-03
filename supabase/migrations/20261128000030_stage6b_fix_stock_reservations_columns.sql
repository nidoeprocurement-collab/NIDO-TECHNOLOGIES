-- NIDO Stage 6B — Remove non-existent released_at column reference from stock_reservations updates
BEGIN;

CREATE OR REPLACE FUNCTION public.update_cart_item_quantity_atomic(
  p_cart_item_id uuid,
  p_new_quantity integer
)
RETURNS public.cart_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_item public.cart_items%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_delta integer;
  v_to_release integer;
  v_res RECORD;
  v_available integer;
  v_is_digital boolean;
  v_updated public.cart_items%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_item
  FROM public.cart_items
  WHERE id = p_cart_item_id
    AND user_id = v_uid
    AND (app.is_nido_internal() OR client_id = app.current_client_id())
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cart item not found or access denied' USING ERRCODE = '42501';
  END IF;

  IF p_new_quantity <= 0 THEN
    PERFORM public.remove_cart_item_and_release(p_cart_item_id);
    RETURN NULL;
  END IF;

  v_is_digital := lower(COALESCE(v_item.fulfillment_type, '')) = 'digital';
  IF NOT v_is_digital AND p_new_quantity < GREATEST(1, COALESCE(v_item.moq, 1)) THEN
    RAISE EXCEPTION 'Quantity cannot be below MOQ (%)', GREATEST(1, COALESCE(v_item.moq, 1)) USING ERRCODE = '22023';
  END IF;

  v_delta := p_new_quantity - v_item.quantity;
  IF NOT v_is_digital AND v_delta <> 0 AND v_item.vendor_product_id IS NOT NULL THEN
    SELECT * INTO v_vp FROM public.vendor_products WHERE id = v_item.vendor_product_id FOR UPDATE;
    IF FOUND THEN
      IF v_delta > 0 THEN
        v_available := GREATEST(0, COALESCE(v_vp.physical_stock, 0) - COALESCE(v_vp.reserved_stock, 0));
        IF v_available < v_delta THEN
          RAISE EXCEPTION 'Insufficient stock available (% available, % additional requested)', v_available, v_delta USING ERRCODE = '22023';
        END IF;
        UPDATE public.vendor_products
        SET reserved_stock = COALESCE(reserved_stock, 0) + v_delta,
            last_stock_update = now()
        WHERE id = v_vp.id;

        INSERT INTO public.stock_reservations (
          client_id, user_id, cart_item_id, vendor_id, vendor_product_id,
          master_catalogue_item_id, quantity, status
        ) VALUES (
          v_item.client_id, v_uid, v_item.id, v_vp.vendor_id, v_vp.id,
          v_item.master_catalogue_item_id, v_delta, 'active'
        );
      ELSE
        v_to_release := ABS(v_delta);
        UPDATE public.vendor_products
        SET reserved_stock = GREATEST(0, COALESCE(reserved_stock, 0) - v_to_release),
            last_stock_update = now()
        WHERE id = v_vp.id;

        FOR v_res IN
          SELECT id, quantity
          FROM public.stock_reservations
          WHERE cart_item_id = v_item.id AND status = 'active'
          ORDER BY created_at DESC
          FOR UPDATE
        LOOP
          EXIT WHEN v_to_release <= 0;
          IF v_res.quantity <= v_to_release THEN
            UPDATE public.stock_reservations
            SET status = 'cancelled',
                updated_at = now()
            WHERE id = v_res.id;
            v_to_release := v_to_release - v_res.quantity;
          ELSE
            UPDATE public.stock_reservations
            SET quantity = v_res.quantity - v_to_release,
                updated_at = now()
            WHERE id = v_res.id;
            v_to_release := 0;
          END IF;
        END LOOP;
      END IF;
    END IF;
  END IF;

  UPDATE public.cart_items
  SET quantity = p_new_quantity,
      updated_at = now()
  WHERE id = v_item.id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_expired_stock_reservations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_res RECORD;
  v_count integer := 0;
BEGIN
  IF NOT app.is_trusted_backend() THEN
    RAISE EXCEPTION 'Trusted backend required' USING ERRCODE = '42501';
  END IF;

  FOR v_res IN
    SELECT id, vendor_product_id, quantity
    FROM public.stock_reservations
    WHERE status = 'active'
      AND expires_at < now()
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_res.vendor_product_id IS NOT NULL THEN
      UPDATE public.vendor_products
      SET reserved_stock = GREATEST(0, COALESCE(reserved_stock, 0) - v_res.quantity),
          last_stock_update = now()
      WHERE id = v_res.vendor_product_id;
    END IF;

    UPDATE public.stock_reservations
    SET status = 'expired',
        updated_at = now()
    WHERE id = v_res.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

COMMIT;
