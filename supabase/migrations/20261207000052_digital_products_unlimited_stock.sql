-- ============================================================================
-- Ensure digital products ALWAYS have unlimited stock in cart & stock RPCs:
-- 1. Helper app.is_digital_only_classification(fulfillment_type, product_type, physical_type)
--    so digital-only products (digital, license, subscription, saas, cloud)
--    are always treated as unlimited even if p_fulfillment_type is omitted.
-- 2. Update reserve_cart_item_stock and update_cart_item_quantity_atomic to use it.
-- ============================================================================

CREATE OR REPLACE FUNCTION app.is_digital_only_classification(
  p_fulfillment_type text,
  p_product_type text,
  p_physical_type text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT
    CASE
      WHEN lower(btrim(COALESCE(p_fulfillment_type, ''))) = 'digital' THEN true
      WHEN lower(btrim(COALESCE(p_fulfillment_type, ''))) IN ('physical', 'hybrid') THEN false
      WHEN lower(COALESCE(p_product_type, '') || ' ' || COALESCE(p_physical_type, '')) LIKE '%hybrid%'
        OR lower(COALESCE(p_product_type, '') || ' ' || COALESCE(p_physical_type, '')) LIKE '%physical%' THEN false
      WHEN lower(COALESCE(p_product_type, '') || ' ' || COALESCE(p_physical_type, '')) ~ '(digital|license|subscription|saas|cloud)' THEN true
      ELSE false
    END;
$$;

REVOKE ALL ON FUNCTION app.is_digital_only_classification(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app.is_digital_only_classification(text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reserve_cart_item_stock(
  p_client_id uuid,
  p_master_catalogue_item_id uuid,
  p_vendor_id uuid,
  p_quantity integer,
  p_configuration jsonb DEFAULT '{}'::jsonb,
  p_configuration_key text DEFAULT '',
  p_configuration_price_adjustment numeric DEFAULT 0,
  p_unit_price_inclusive numeric DEFAULT 0,
  p_client_selling_price_excl_gst numeric DEFAULT 0,
  p_landed_cost numeric DEFAULT 0,
  p_gst_snapshot numeric DEFAULT NULL,
  p_hsn_snapshot text DEFAULT NULL,
  p_fulfillment_type text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS public.cart_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_vp public.vendor_products%ROWTYPE;
  v_mci public.master_catalogue_items%ROWTYPE;
  v_vendor public.vendors%ROWTYPE;
  v_cps public.client_pricing_settings%ROWTYPE;
  v_has_cps boolean := false;
  v_available integer;
  v_is_digital boolean;
  v_existing public.cart_items%ROWTYPE;
  v_cart_item public.cart_items%ROWTYPE;
  v_new_qty integer;
  v_base_vendor_cost numeric(12, 2);
  v_server_landed_cost numeric(12, 2);
  v_landed_cost numeric(12, 2);
  v_per_unit_pct numeric(10, 4) := 0;
  v_total_pct numeric(10, 4) := 0;
  v_profit_pct numeric(10, 4) := 0;
  v_subtotal_cost numeric(12, 2);
  v_server_selling_excl numeric(12, 2);
  v_selling_excl_gst numeric(12, 2);
  v_gst_rate numeric(5, 2);
  v_hsn text;
  v_unit_incl numeric(12, 2);
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT (app.is_nido_internal() OR app.current_client_id() = p_client_id) THEN
    RAISE EXCEPTION 'Cannot reserve stock for another client' USING ERRCODE = '42501';
  END IF;
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION 'Quantity must be at least 1' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_configuration_price_adjustment, 0) < 0
     OR COALESCE(p_unit_price_inclusive, 0) < 0
     OR COALESCE(p_client_selling_price_excl_gst, 0) < 0
     OR COALESCE(p_landed_cost, 0) < 0
     OR COALESCE(p_gst_snapshot, 0) < 0 THEN
    RAISE EXCEPTION 'Negative price or tax values are not permitted' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.client_catalogue_items cci
    WHERE cci.client_id = p_client_id
      AND cci.master_catalogue_item_id = p_master_catalogue_item_id
      AND cci.status = 'Active'
      AND (app.is_nido_internal() OR (cci.publish_status = 'published' AND cci.visibility = 'visible'))
  ) THEN
    RAISE EXCEPTION 'Product is not assigned or published for this client' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_mci FROM public.master_catalogue_items WHERE id = p_master_catalogue_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Master catalogue product not found' USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_vendor FROM public.vendors WHERE id = p_vendor_id AND archived = false;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected vendor is unavailable' USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_vp
  FROM public.vendor_products
  WHERE vendor_id = p_vendor_id
    AND master_catalogue_item_id = p_master_catalogue_item_id
    AND status = 'Active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected vendor does not supply this product' USING ERRCODE = '23503';
  END IF;

  v_gst_rate := GREATEST(
    0,
    LEAST(
      100,
      COALESCE(
        NULLIF(p_gst_snapshot, 0),
        NULLIF(v_mci.gst_percentage, 0),
        NULLIF(v_vp.tax_percentage, 0),
        0
      )
    )
  );
  v_hsn := COALESCE(NULLIF(btrim(v_mci.hsn_code), ''), p_hsn_snapshot);

  v_base_vendor_cost := round(
    GREATEST(0, COALESCE(v_vp.price, 0))
    + GREATEST(0, COALESCE(v_vp.handling_charge, 0))
    + GREATEST(0, COALESCE(v_vp.delivery_charge, 0))
    + GREATEST(0, COALESCE(v_vp.other_charge, 0)),
    2
  );
  v_server_landed_cost := round(
    (v_base_vendor_cost + COALESCE(p_configuration_price_adjustment, 0)) * (1 + v_gst_rate / 100.0),
    2
  );
  v_landed_cost := GREATEST(v_server_landed_cost, round(COALESCE(p_landed_cost, 0), 2));

  SELECT * INTO v_cps FROM public.client_pricing_settings WHERE client_id = p_client_id;
  v_has_cps := FOUND;

  IF v_has_cps AND jsonb_typeof(v_cps.per_unit_charges) = 'array' THEN
    SELECT COALESCE(SUM(GREATEST(0, COALESCE((elem ->> 'value')::numeric, 0))), 0)
    INTO v_per_unit_pct
    FROM jsonb_array_elements(v_cps.per_unit_charges) AS elem;
  END IF;

  SELECT COALESCE(
    (SELECT profit_pct FROM public.client_product_profit_rules
     WHERE client_id = p_client_id AND master_catalogue_item_id = p_master_catalogue_item_id),
    CASE WHEN v_has_cps THEN v_cps.profit_pct ELSE 0 END,
    0
  ) INTO v_profit_pct;

  v_total_pct := CASE WHEN v_has_cps THEN COALESCE(v_cps.overhead_pct, 0) ELSE 0 END + v_per_unit_pct;
  v_subtotal_cost := v_landed_cost * (1 + v_total_pct / 100.0);
  v_server_selling_excl := round(v_subtotal_cost * (1 + v_profit_pct / 100.0), 2);
  v_selling_excl_gst := GREATEST(v_server_selling_excl, round(COALESCE(p_client_selling_price_excl_gst, 0), 2));

  v_unit_incl := v_selling_excl_gst * (1 + v_gst_rate / 100.0);
  IF v_has_cps THEN
    IF v_cps.round_off = 'nearest' THEN
      v_unit_incl := round(v_unit_incl);
    ELSIF v_cps.round_off = 'up' THEN
      v_unit_incl := ceil(v_unit_incl);
    ELSIF v_cps.round_off = 'down' THEN
      v_unit_incl := floor(v_unit_incl);
    ELSE
      v_unit_incl := round(v_unit_incl, 2);
    END IF;
  ELSE
    v_unit_incl := round(v_unit_incl, 2);
  END IF;

  -- Digital-only products always have unlimited stock
  v_is_digital := app.is_digital_only_classification(
    p_fulfillment_type,
    COALESCE(p_metadata->>'productType', v_mci.product_type),
    COALESCE(p_metadata->>'physicalType', v_mci.physical_type)
  );
  IF NOT v_is_digital THEN
    IF p_quantity < GREATEST(1, COALESCE(v_vp.moq, 1)) THEN
      RAISE EXCEPTION 'Quantity (%) is below vendor MOQ (%)', p_quantity, GREATEST(1, COALESCE(v_vp.moq, 1)) USING ERRCODE = '22023';
    END IF;
    v_available := GREATEST(0, COALESCE(v_vp.physical_stock, 0) - COALESCE(v_vp.reserved_stock, 0));
    IF v_available < p_quantity THEN
      RAISE EXCEPTION 'Insufficient stock available (% available, % requested)', v_available, p_quantity USING ERRCODE = '22023';
    END IF;
    UPDATE public.vendor_products
    SET reserved_stock = COALESCE(reserved_stock, 0) + p_quantity,
        last_stock_update = now()
    WHERE id = v_vp.id;
  END IF;

  SELECT * INTO v_existing
  FROM public.cart_items
  WHERE user_id = v_uid
    AND client_id = p_client_id
    AND master_catalogue_item_id = p_master_catalogue_item_id
    AND COALESCE(vendor_id, '00000000-0000-0000-0000-000000000000'::uuid) = p_vendor_id
    AND configuration_key = COALESCE(p_configuration_key, '');

  IF FOUND THEN
    v_new_qty := v_existing.quantity + p_quantity;
    UPDATE public.cart_items
    SET quantity = v_new_qty,
        unit_price_inclusive = v_unit_incl,
        client_selling_price_excl_gst = v_selling_excl_gst,
        vendor_price = COALESCE(v_vp.price, 0),
        landed_cost = v_landed_cost,
        gst_snapshot = v_gst_rate,
        hsn_snapshot = v_hsn,
        fulfillment_type = COALESCE(NULLIF(p_fulfillment_type, ''), CASE WHEN v_is_digital THEN 'digital' ELSE v_existing.fulfillment_type END),
        updated_at = now()
    WHERE id = v_existing.id
    RETURNING * INTO v_cart_item;
  ELSE
    INSERT INTO public.cart_items (
      user_id, client_id, master_catalogue_item_id, vendor_id, vendor_product_id,
      quantity, configuration, configuration_key, configuration_price_adjustment,
      unit_price_inclusive, client_selling_price_excl_gst, vendor_price, landed_cost,
      gst_snapshot, hsn_snapshot, vendor_rating, lead_time, moq, fulfillment_type, metadata
    ) VALUES (
      v_uid, p_client_id, p_master_catalogue_item_id, p_vendor_id, v_vp.id,
      p_quantity, COALESCE(p_configuration, '{}'::jsonb), COALESCE(p_configuration_key, ''),
      COALESCE(p_configuration_price_adjustment, 0),
      v_unit_incl, v_selling_excl_gst,
      COALESCE(v_vp.price, 0), v_landed_cost,
      v_gst_rate, v_hsn, v_vendor.rating, v_vp.lead_time,
      GREATEST(1, COALESCE(v_vp.moq, 1)),
      COALESCE(NULLIF(p_fulfillment_type, ''), CASE WHEN v_is_digital THEN 'digital' ELSE NULL END),
      COALESCE(p_metadata, '{}'::jsonb)
    )
    RETURNING * INTO v_cart_item;
  END IF;

  IF NOT v_is_digital THEN
    INSERT INTO public.stock_reservations (
      client_id, user_id, cart_item_id, vendor_id, vendor_product_id,
      master_catalogue_item_id, quantity, status
    ) VALUES (
      p_client_id, v_uid, v_cart_item.id, p_vendor_id, v_vp.id,
      p_master_catalogue_item_id, p_quantity, 'active'
    );
  END IF;

  RETURN v_cart_item;
END;
$$;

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
  v_mci public.master_catalogue_items%ROWTYPE;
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

  SELECT * INTO v_mci FROM public.master_catalogue_items WHERE id = v_item.master_catalogue_item_id;
  v_is_digital := app.is_digital_only_classification(
    v_item.fulfillment_type,
    COALESCE(v_item.metadata->>'productType', v_mci.product_type),
    COALESCE(v_item.metadata->>'physicalType', v_mci.physical_type)
  );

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
            SET status = 'released',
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
