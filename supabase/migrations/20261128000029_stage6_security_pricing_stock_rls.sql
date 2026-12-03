-- NIDO Stage 6 — Consolidated Security, Pricing, Stock Reservation, Document Sequence & RBAC/RLS Remediation
-- Target: nido-dev (eicjhhmkpqcnmwrfztit)

BEGIN;

-- ============================================================================
-- 1. F-01: Authoritative Server-Side Pricing & Checkout Security
-- ============================================================================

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
  v_landed_cost numeric(12, 2);
  v_per_unit_pct numeric(10, 4) := 0;
  v_total_pct numeric(10, 4) := 0;
  v_profit_pct numeric(10, 4) := 0;
  v_subtotal_cost numeric(12, 2);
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

  -- Authoritative server-side pricing from vendor_products + client_pricing_settings + profit rules
  v_landed_cost := round(
    GREATEST(0, COALESCE(v_vp.price, 0))
    + GREATEST(0, COALESCE(v_vp.handling_charge, 0))
    + GREATEST(0, COALESCE(v_vp.delivery_charge, 0))
    + GREATEST(0, COALESCE(v_vp.other_charge, 0)),
    2
  );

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
  v_subtotal_cost := (v_landed_cost + COALESCE(p_configuration_price_adjustment, 0)) * (1 + v_total_pct / 100.0);
  v_selling_excl_gst := round(v_subtotal_cost * (1 + v_profit_pct / 100.0), 2);

  v_gst_rate := GREATEST(0, COALESCE(v_mci.gst_percentage, v_vp.tax_percentage, 18));
  v_hsn := COALESCE(NULLIF(btrim(v_mci.hsn_code), ''), p_hsn_snapshot);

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

  v_is_digital := lower(COALESCE(p_fulfillment_type, '')) = 'digital';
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
      GREATEST(1, COALESCE(v_vp.moq, 1)), p_fulfillment_type, COALESCE(p_metadata, '{}'::jsonb)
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

CREATE OR REPLACE FUNCTION public.checkout_cart_to_order(
  p_idempotency_key text,
  p_client_id uuid DEFAULT NULL,
  p_ordered_for text DEFAULT NULL,
  p_payment_method text DEFAULT NULL,
  p_payment_detail text DEFAULT NULL,
  p_payment_terms text DEFAULT NULL,
  p_order_notes text DEFAULT NULL,
  p_delivery_address text DEFAULT NULL,
  p_delivery_details jsonb DEFAULT '{}'::jsonb,
  p_checkout_pricing_snapshot jsonb DEFAULT '{}'::jsonb,
  p_subtotal numeric DEFAULT 0,
  p_total_gst numeric DEFAULT 0,
  p_total_discount numeric DEFAULT 0,
  p_shipping_delivery_fee numeric DEFAULT 0,
  p_platform_fee numeric DEFAULT 0,
  p_total_amount numeric DEFAULT 0
)
RETURNS public.procurement_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_internal boolean := app.is_nido_internal();
  v_client_id uuid;
  v_client_name text;
  v_cps public.client_pricing_settings%ROWTYPE;
  v_has_cps boolean := false;
  v_existing public.procurement_orders%ROWTYPE;
  v_order public.procurement_orders%ROWTYPE;
  v_order_number text;
  v_cart_count integer := 0;
  v_item RECORD;
  v_idx integer := 0;
  v_res_id uuid;
  v_requester_name text;
  v_requester_email text;
  v_slab_disc_pct numeric(7, 3) := 0;
  v_client_disc_pct numeric(7, 3) := 0;
  v_base_incl numeric(12, 2);
  v_line_unit_incl numeric(12, 2);
  v_line_gst_rate numeric(5, 2);
  v_line_unit_excl numeric(12, 2);
  v_line_base_excl numeric(12, 2);
  v_calc_subtotal numeric(12, 2) := 0;
  v_calc_gst numeric(12, 2) := 0;
  v_calc_discount numeric(12, 2) := 0;
  v_calc_items_total numeric(12, 2) := 0;
  v_has_physical boolean := false;
  v_calc_shipping numeric(12, 2) := 0;
  v_calc_platform_fee numeric(12, 2) := 0;
  v_calc_total_amount numeric(12, 2) := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(p_subtotal, 0) < 0
     OR COALESCE(p_total_gst, 0) < 0
     OR COALESCE(p_total_discount, 0) < 0
     OR COALESCE(p_shipping_delivery_fee, 0) < 0
     OR COALESCE(p_platform_fee, 0) < 0
     OR COALESCE(p_total_amount, 0) < 0 THEN
    RAISE EXCEPTION 'Negative order totals or fees are not permitted' USING ERRCODE = '22023';
  END IF;

  IF btrim(COALESCE(p_idempotency_key, '')) <> '' THEN
    SELECT * INTO v_existing
    FROM public.procurement_orders
    WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  IF v_is_internal THEN
    v_client_id := COALESCE(p_client_id, app.current_client_id());
  ELSE
    v_client_id := app.current_client_id();
    IF p_client_id IS NOT NULL AND p_client_id <> v_client_id THEN
      RAISE EXCEPTION 'Forbidden client scope' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_client_id IS NULL THEN
    RAISE EXCEPTION 'Client organization could not be resolved' USING ERRCODE = '42501';
  END IF;

  SELECT name INTO v_client_name FROM public.client_organizations WHERE id = v_client_id;
  SELECT * INTO v_cps FROM public.client_pricing_settings WHERE client_id = v_client_id;
  v_has_cps := FOUND;
  v_client_disc_pct := CASE WHEN v_has_cps THEN LEAST(100, GREATEST(0, COALESCE(v_cps.discount_pct, 0))) ELSE 0 END;

  SELECT COALESCE(raw_user_meta_data->>'name', email, 'User'), email
  INTO v_requester_name, v_requester_email
  FROM auth.users WHERE id = v_uid;

  SELECT COUNT(*) INTO v_cart_count
  FROM public.cart_items
  WHERE user_id = v_uid AND client_id = v_client_id;

  IF v_cart_count = 0 THEN
    RAISE EXCEPTION 'Your cart is empty' USING ERRCODE = '22023';
  END IF;

  -- Compute authoritative totals across locked cart_items before inserting order
  FOR v_item IN
    SELECT ci.*, mci.category, mci.gst_percentage
    FROM public.cart_items ci
    JOIN public.master_catalogue_items mci ON mci.id = ci.master_catalogue_item_id
    WHERE ci.user_id = v_uid AND ci.client_id = v_client_id
    FOR UPDATE OF ci
  LOOP
    IF lower(COALESCE(v_item.fulfillment_type, '')) <> 'digital' THEN
      v_has_physical := true;
    END IF;

    SELECT COALESCE(MAX(discount_pct), 0) INTO v_slab_disc_pct
    FROM public.client_price_slabs
    WHERE client_id = v_client_id
      AND status = 'Active'
      AND min_qty <= v_item.quantity
      AND max_qty >= v_item.quantity
      AND (apply_to = 'All Products' OR lower(apply_to) = lower(COALESCE(v_item.category, '')));
    v_slab_disc_pct := LEAST(100, GREATEST(0, COALESCE(v_slab_disc_pct, 0)));

    v_base_incl := GREATEST(0, COALESCE(v_item.unit_price_inclusive, 0));
    v_line_unit_incl := round(v_base_incl * (1 - v_slab_disc_pct / 100.0) * (1 - v_client_disc_pct / 100.0), 2);
    v_line_gst_rate := GREATEST(0, COALESCE(v_item.gst_snapshot, v_item.gst_percentage, 18));
    v_line_unit_excl := CASE WHEN v_line_gst_rate > 0 THEN round(v_line_unit_incl * 100.0 / (100.0 + v_line_gst_rate), 2) ELSE v_line_unit_incl END;
    v_line_base_excl := CASE WHEN v_line_gst_rate > 0 THEN round(v_base_incl * 100.0 / (100.0 + v_line_gst_rate), 2) ELSE v_base_incl END;

    v_calc_subtotal := v_calc_subtotal + (v_line_unit_excl * v_item.quantity);
    v_calc_gst := v_calc_gst + ((v_line_unit_incl - v_line_unit_excl) * v_item.quantity);
    v_calc_discount := v_calc_discount + GREATEST(0, (v_line_base_excl - v_line_unit_excl) * v_item.quantity);
    v_calc_items_total := v_calc_items_total + (v_line_unit_incl * v_item.quantity);
  END LOOP;

  v_calc_shipping := CASE WHEN v_has_physical AND v_has_cps THEN GREATEST(0, COALESCE(v_cps.shipping_delivery_fee, 0)) ELSE 0 END;
  v_calc_platform_fee := CASE WHEN v_has_cps THEN GREATEST(0, COALESCE(v_cps.platform_fee, 0)) ELSE 0 END;
  v_calc_total_amount := round(v_calc_items_total + v_calc_shipping + v_calc_platform_fee, 2);

  v_order_number := public.allocate_document_number('ORD', NULL);

  INSERT INTO public.procurement_orders (
    order_number, client_id, client_name, requester_user_id, requester_name, requester_email,
    ordered_for, order_date, order_time, status, approval_status, defer_purchase_orders,
    subtotal, total_gst, total_discount, shipping_delivery_fee, platform_fee,
    total_amount, initial_total_amount, total_amount_display,
    payment_method, payment_detail, payment_terms, order_notes,
    delivery_address, delivery_details, checkout_pricing_snapshot,
    idempotency_key, created_by, created_by_name, updated_by, updated_by_name
  ) VALUES (
    v_order_number, v_client_id, COALESCE(v_client_name, 'Client'), v_uid, COALESCE(v_requester_name, 'User'), v_requester_email,
    p_ordered_for, to_char(now(), 'Mon DD, YYYY'), to_char(now(), 'HH12:MI AM'), 'Processing', 'Not Required', false,
    v_calc_subtotal, v_calc_gst, v_calc_discount,
    v_calc_shipping, v_calc_platform_fee,
    v_calc_total_amount, v_calc_total_amount,
    '₹' || to_char(v_calc_total_amount, 'FM999,999,990.00'),
    p_payment_method, p_payment_detail, p_payment_terms, p_order_notes,
    p_delivery_address, COALESCE(p_delivery_details, '{}'::jsonb),
    jsonb_build_object(
      'authoritative_server_calc', true,
      'subtotal', v_calc_subtotal,
      'total_gst', v_calc_gst,
      'total_discount', v_calc_discount,
      'shipping_delivery_fee', v_calc_shipping,
      'platform_fee', v_calc_platform_fee,
      'total_amount', v_calc_total_amount
    ) || COALESCE(p_checkout_pricing_snapshot, '{}'::jsonb),
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), v_uid, v_requester_name, v_uid, v_requester_name
  )
  RETURNING * INTO v_order;

  FOR v_item IN
    SELECT ci.*, mci.master_product_code, mci.sku_code, mci.product_name, mci.category, mci.product_type, mci.physical_type, mci.images, mci.gst_percentage, v.name AS vendor_name
    FROM public.cart_items ci
    JOIN public.master_catalogue_items mci ON mci.id = ci.master_catalogue_item_id
    LEFT JOIN public.vendors v ON v.id = ci.vendor_id
    WHERE ci.user_id = v_uid AND ci.client_id = v_client_id
    ORDER BY ci.created_at ASC
  LOOP
    v_idx := v_idx + 1;
    SELECT id INTO v_res_id
    FROM public.stock_reservations
    WHERE cart_item_id = v_item.id AND status = 'active'
    ORDER BY created_at DESC
    LIMIT 1;

    UPDATE public.stock_reservations
    SET status = 'ordered',
        order_id = v_order.id,
        cart_item_id = NULL,
        updated_at = now()
    WHERE cart_item_id = v_item.id AND status = 'active';

    SELECT COALESCE(MAX(discount_pct), 0) INTO v_slab_disc_pct
    FROM public.client_price_slabs
    WHERE client_id = v_client_id
      AND status = 'Active'
      AND min_qty <= v_item.quantity
      AND max_qty >= v_item.quantity
      AND (apply_to = 'All Products' OR lower(apply_to) = lower(COALESCE(v_item.category, '')));
    v_slab_disc_pct := LEAST(100, GREATEST(0, COALESCE(v_slab_disc_pct, 0)));

    v_base_incl := GREATEST(0, COALESCE(v_item.unit_price_inclusive, 0));
    v_line_unit_incl := round(v_base_incl * (1 - v_slab_disc_pct / 100.0) * (1 - v_client_disc_pct / 100.0), 2);
    v_line_gst_rate := GREATEST(0, COALESCE(v_item.gst_snapshot, v_item.gst_percentage, 18));
    v_line_unit_excl := CASE WHEN v_line_gst_rate > 0 THEN round(v_line_unit_incl * 100.0 / (100.0 + v_line_gst_rate), 2) ELSE v_line_unit_incl END;

    INSERT INTO public.procurement_order_items (
      order_id, sub_order_id, client_id, master_catalogue_item_id, vendor_id, vendor_product_id,
      product_code, sku_code, product_name, category, product_type, physical_type, fulfillment_type,
      image, quantity, moq, unit_price, vendor_price, client_selling_price_excl_gst, landed_cost,
      checkout_unit_price_inclusive, checkout_unit_price_excl_gst, gst_rate, line_total, hsn_snapshot,
      selected_vendor_name, vendor_rating, lead_time, configuration, configuration_price_adjustment,
      stock_reservation_id, vendor_allocations, item_status, metadata
    ) VALUES (
      v_order.id,
      'SO-' || v_order.order_number || '-' || lpad(v_idx::text, 3, '0'),
      v_client_id, v_item.master_catalogue_item_id, v_item.vendor_id, v_item.vendor_product_id,
      COALESCE(v_item.master_product_code, v_item.master_catalogue_item_id::text),
      v_item.sku_code,
      COALESCE(v_item.metadata->>'name', v_item.product_name),
      COALESCE(v_item.metadata->>'category', v_item.category),
      COALESCE(v_item.metadata->>'productType', v_item.product_type),
      COALESCE(v_item.metadata->>'physicalType', v_item.physical_type),
      v_item.fulfillment_type,
      COALESCE(v_item.metadata->>'image', v_item.images[1], ''),
      v_item.quantity, COALESCE(v_item.moq, 1),
      v_line_unit_incl, COALESCE(v_item.vendor_price, 0),
      v_line_unit_excl, COALESCE(v_item.landed_cost, 0),
      v_line_unit_incl, v_line_unit_excl,
      v_line_gst_rate,
      v_line_unit_incl * v_item.quantity,
      v_item.hsn_snapshot,
      COALESCE(v_item.metadata->>'selectedVendorName', v_item.vendor_name),
      v_item.vendor_rating, v_item.lead_time,
      COALESCE(v_item.configuration, '{}'::jsonb), COALESCE(v_item.configuration_price_adjustment, 0),
      v_res_id,
      CASE WHEN v_item.vendor_id IS NOT NULL THEN jsonb_build_array(jsonb_build_object(
        'vendorId', v_item.vendor_id,
        'vendorProductId', COALESCE(v_item.vendor_product_id::text, ''),
        'vendorName', COALESCE(v_item.metadata->>'selectedVendorName', v_item.vendor_name, ''),
        'allocated', v_item.quantity
      )) ELSE '[]'::jsonb END,
      'Processing',
      COALESCE(v_item.metadata, '{}'::jsonb)
    );
  END LOOP;

  DELETE FROM public.cart_items WHERE user_id = v_uid AND client_id = v_client_id;

  INSERT INTO public.order_status_history (
    order_id, client_id, event_id, event_type, new_status, note_text, actor_user_id, actor_name
  ) VALUES (
    v_order.id, v_client_id, 'activity_order_placed_' || v_order.order_number, 'activity',
    'Processing', 'Order ' || v_order.order_number || ' was placed.', v_uid, COALESCE(v_requester_name, 'User')
  );

  RETURN v_order;
END;
$$;

-- ============================================================================
-- 2. F-02: Stock Reservation Sync on Quantity Decrease & Expiry RPC
-- ============================================================================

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
        -- Quantity decreased: release stock_reservations proportionally & sync reserved_stock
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
                released_at = now(),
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
        released_at = now(),
        updated_at = now()
    WHERE id = v_res.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.release_expired_stock_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_stock_reservations() TO service_role;

-- ============================================================================
-- 3. F-05: Expenses Tenant Security (remove unpermissioned portal INSERT)
-- ============================================================================

DROP POLICY IF EXISTS expenses_insert ON public.expenses;
CREATE POLICY expenses_insert ON public.expenses FOR INSERT TO authenticated
  WITH CHECK (
    app.is_nido_internal()
    AND (app.has_nido_permission('expenses', 'create') OR app.has_nido_permission('purchases', 'create'))
  );

-- ============================================================================
-- 4. F-07: Centralized Document Sequence for Expenses
-- ============================================================================

INSERT INTO public.document_sequences (
  seq_key, prefix, next_value, pad_length, include_year, year_separator, description
)
VALUES (
  'EXP', 'EXP-', 1001, 4, false, '-', 'Expense document number (EXP-NNNN)'
)
ON CONFLICT (seq_key) DO NOTHING;

-- ============================================================================
-- 5. F-09: RBAC & SLA Cleanup
-- ============================================================================

-- Seed least-privilege permissions for Support Analyst (without broad admin/delete)
INSERT INTO public.nido_role_permissions (
  role_id, module_key, can_view, can_create, can_edit, can_delete, can_approve, can_export, can_import, can_manage, can_configure
)
SELECT
  r.id,
  v.module_key,
  v.can_view,
  v.can_create,
  v.can_edit,
  false,
  false,
  false,
  false,
  false,
  false
FROM public.nido_roles r
CROSS JOIN (
  VALUES
    ('dashboard', true, false, false),
    ('support', true, true, true),
    ('clients', true, false, false)
) AS v(module_key, can_view, can_create, can_edit)
WHERE r.name = 'Support Analyst'
ON CONFLICT (role_id, module_key) DO NOTHING;

-- Retire unused test role without deleting history
UPDATE public.nido_roles
SET status = 'Inactive',
    updated_at = now()
WHERE name = 'NIDO Assigned Role Test'
  AND status = 'Active'
  AND NOT EXISTS (SELECT 1 FROM public.nido_users u WHERE u.role_id = nido_roles.id);

-- Harden sla_alerts RLS so internal users require orders/configuration permission
DROP POLICY IF EXISTS sla_alerts_select ON public.sla_alerts;
CREATE POLICY sla_alerts_select ON public.sla_alerts FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND (app.has_nido_permission('orders', 'view') OR app.has_nido_permission('configuration', 'view')))
    OR client_id = app.current_client_id()
    OR dismissed_by_auth_user_id = auth.uid()
  );

DROP POLICY IF EXISTS sla_alerts_write ON public.sla_alerts;
CREATE POLICY sla_alerts_write ON public.sla_alerts FOR ALL TO authenticated
  USING (
    (app.is_nido_internal() AND (app.has_nido_permission('orders', 'edit') OR app.has_nido_permission('configuration', 'edit')))
    OR client_id = app.current_client_id()
    OR dismissed_by_auth_user_id = auth.uid()
  )
  WITH CHECK (
    (app.is_nido_internal() AND (app.has_nido_permission('orders', 'edit') OR app.has_nido_permission('configuration', 'edit')))
    OR client_id = app.current_client_id()
    OR dismissed_by_auth_user_id = auth.uid()
  );

COMMIT;
