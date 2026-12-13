-- Migration 20261213000090:
-- Digital product order lifecycle & OTP-gated key file delivery:
-- 1. When a Draft PO is confirmed (raise_purchase_order_and_consume_stock),
--    digital items move to 'Provisioning' (in both purchase_order_items and
--    procurement_order_items), while physical items remain 'Processing'.
-- 2. In handle_purchase_order_item_lifecycle, PO-level 'Provisioned' stays on
--    PO Details only and does NOT overwrite procurement_order_items.
-- 3. derive_procurement_order_status supports 'Provisioning', 'Provisioned',
--    and 'Activated & Completed' for digital orders without affecting physical.
-- 4. digital_key_deliveries table + RPCs store key files in backend, generate
--    a secure download link token, issue a 6-digit OTP to Client Admin email,
--    and release the file only after OTP verification.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Ensure purchase_orders_status_check allows all digital statuses too
DO $$
DECLARE
  v_constraint record;
BEGIN
  FOR v_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.purchase_orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.purchase_orders DROP CONSTRAINT IF EXISTS %I', v_constraint.conname);
  END LOOP;
END
$$;

ALTER TABLE public.purchase_orders
  ADD CONSTRAINT purchase_orders_status_check CHECK (
    status IN (
      'Draft',
      'Pending',
      'Confirmed',
      'Processing',
      'Provisioning',
      'Pending Shipping',
      'Partially Shipped',
      'Shipped',
      'Partially Delivered',
      'Delivered',
      'Provisioned',
      'Partially Provisioned',
      'Validated',
      'Activated',
      'Activated & Completed',
      'Vendor Notified',
      'Accepted',
      'Dispatched',
      'Completed',
      'Cancelled'
    )
    OR status LIKE 'Partially Provisioned%'
  );

-- Update derive_procurement_order_status to handle digital statuses cleanly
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
  v_all_digital boolean;
  v_digital_completed integer;
  v_digital_provisioned integer;
  v_digital_provisioning integer;
BEGIN
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) = 'cancelled'),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('delivered', 'delivered to client', 'completed', 'validated', 'return completed', 'partially returned', 'activated & completed')),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('shipped', 'partially shipped', 'partially delivered')),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('processing', 'po raised', 'po confirmed', 'vendor processing', 'provisioning', 'partially provisioned', 'provisioned', 'return request raised', 'return approved', 'pickup scheduled', 'pickup done')),
    BOOL_AND(lower(COALESCE(product_type, 'physical')) = 'digital'),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('activated & completed', 'activated', 'completed')),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) = 'provisioned'),
    COUNT(*) FILTER (WHERE lower(COALESCE(item_status, '')) IN ('provisioning', 'processing', 'partially provisioned'))
  INTO
    v_total, v_cancelled, v_delivered, v_shipped, v_processing,
    v_all_digital, v_digital_completed, v_digital_provisioned, v_digital_provisioning
  FROM public.procurement_order_items
  WHERE order_id = p_order_id;

  IF v_total = 0 THEN
    RETURN NULL;
  END IF;

  IF v_cancelled = v_total THEN
    RETURN 'Cancelled';
  END IF;

  IF COALESCE(v_all_digital, false) THEN
    IF v_digital_completed = (v_total - v_cancelled) AND v_digital_completed > 0 THEN
      RETURN 'Activated & Completed';
    END IF;
    IF (v_digital_provisioned + v_digital_completed) = (v_total - v_cancelled) AND v_digital_provisioned > 0 THEN
      RETURN 'Provisioned';
    END IF;
    IF v_digital_provisioning > 0 OR v_digital_provisioned > 0 OR v_digital_completed > 0 THEN
      RETURN 'Provisioning';
    END IF;
    RETURN 'Pending';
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

-- Update raise_purchase_order_and_consume_stock: digital items -> Provisioning, physical items -> Processing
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

-- Do NOT sync PO-level 'Provisioned' to procurement_order_items (Order Details stays Provisioning until updated in Order Details)
CREATE OR REPLACE FUNCTION public.handle_purchase_order_item_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_po public.purchase_orders%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_is_digital boolean := false;
  v_prev_qty integer := 0;
  v_new_qty integer := 0;
  v_actor_name text;
  v_uid uuid := auth.uid();
  v_derived_order_status text;
  v_new_lower text;
BEGIN
  IF NEW.item_status IS NOT DISTINCT FROM OLD.item_status THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = NEW.purchase_order_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_actor_name := public._resolve_actor_name(v_uid, 'System');
  v_new_lower := lower(COALESCE(NEW.item_status, ''));

  IF NEW.master_catalogue_item_id IS NOT NULL THEN
    SELECT (lower(COALESCE(product_type, 'physical')) = 'digital')
    INTO v_is_digital
    FROM public.master_catalogue_items
    WHERE id = NEW.master_catalogue_item_id;
  END IF;
  IF NOT COALESCE(v_is_digital, false) THEN
    v_is_digital := lower(COALESCE(NEW.product_type, '')) = 'digital';
  END IF;

  IF v_new_lower = 'cancelled'
     AND lower(COALESCE(OLD.item_status, '')) <> 'cancelled' THEN

    IF lower(COALESCE(OLD.item_status, '')) IN ('shipped', 'partially delivered', 'delivered') THEN
      RAISE EXCEPTION 'Cannot cancel PO item % because it is already %', NEW.sub_order_id, OLD.item_status
        USING ERRCODE = 'P0001';
    END IF;

    NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());

    IF COALESCE(v_po.stock_consumed, false) = true THEN
      IF NOT COALESCE(OLD.stock_restored, false)
         AND NOT COALESCE(v_is_digital, false)
         AND COALESCE(NEW.qty, 0) > 0 THEN

        SELECT * INTO v_vp
        FROM public.vendor_products
        WHERE vendor_id = v_po.vendor_id
          AND master_catalogue_item_id = NEW.master_catalogue_item_id
        FOR UPDATE;

        IF FOUND THEN
          v_prev_qty := COALESCE(v_vp.physical_stock, 0);
          v_new_qty := v_prev_qty + NEW.qty;

          UPDATE public.vendor_products
          SET physical_stock = v_new_qty, updated_at = now()
          WHERE id = v_vp.id;

          INSERT INTO public.inventory_transactions (
            transaction_reference, idempotency_key, transaction_type,
            master_catalogue_item_id, master_product_code, product_name,
            vendor_id, client_id, purchase_order_id, purchase_order_item_id,
            field, quantity, previous_quantity, new_quantity, performed_by, reason
          ) VALUES (
            'TXN-POC-' || replace(NEW.id::text, '-', ''),
            'po_cancel_restore_' || NEW.id::text,
            'PO Cancelled',
            NEW.master_catalogue_item_id,
            COALESCE(NEW.product_code, NEW.sku, ''),
            COALESCE(NEW.item_name, 'Product'),
            v_po.vendor_id, v_po.client_id, v_po.id, NEW.id,
            'physicalStock', NEW.qty, v_prev_qty, v_new_qty,
            v_actor_name,
            COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), 'Confirmed PO item cancelled')
          )
          ON CONFLICT (idempotency_key) DO NOTHING;

          NEW.stock_restored := true;
          NEW.stock_restored_at := now();
        END IF;
      END IF;

      IF NEW.order_item_id IS NOT NULL THEN
        IF lower(COALESCE(NEW.cancel_source, '')) = 'order-details' THEN
          UPDATE public.procurement_order_items
          SET item_status = 'Cancelled',
              cancelled_at = COALESCE(cancelled_at, now()),
              cancel_reason = COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), cancel_reason)
          WHERE id = NEW.order_item_id
            AND lower(COALESCE(item_status, '')) <> 'cancelled';
        ELSE
          UPDATE public.procurement_order_items
          SET item_status = CASE WHEN lower(COALESCE(item_status, '')) = 'cancelled' THEN item_status ELSE 'Pending' END,
              vendor_id = CASE WHEN vendor_id = v_po.vendor_id THEN NULL ELSE vendor_id END,
              vendor_product_id = CASE WHEN vendor_id = v_po.vendor_id THEN NULL ELSE vendor_product_id END,
              selected_vendor_name = CASE WHEN vendor_id = v_po.vendor_id THEN NULL ELSE selected_vendor_name END,
              vendor_allocations = CASE WHEN vendor_id = v_po.vendor_id THEN '[]'::jsonb ELSE vendor_allocations END
          WHERE id = NEW.order_item_id;
        END IF;
      END IF;
    ELSE
      IF NEW.order_item_id IS NOT NULL THEN
        UPDATE public.procurement_order_items
        SET item_status = 'Cancelled',
            cancelled_at = COALESCE(cancelled_at, now()),
            cancel_reason = COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), cancel_reason)
        WHERE id = NEW.order_item_id
          AND lower(COALESCE(item_status, '')) <> 'cancelled';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
    sub_order_id, entity_type, previous_status, new_status, qty, reason,
    note, actor_id, actor_name, actor_role
  ) VALUES (
    v_po.order_id, NEW.order_item_id, v_po.id, NEW.id,
    NEW.sub_order_id, 'purchase_order_item', OLD.item_status, NEW.item_status, NEW.qty,
    NEW.cancel_reason,
    format('PO %s item %s status changed from %s to %s', v_po.po_number, COALESCE(NEW.sub_order_id, NEW.id::text), COALESCE(OLD.item_status, 'Pending'), NEW.item_status),
    v_uid, v_actor_name, 'nido_internal'
  );

  IF v_po.order_id IS NOT NULL THEN
    v_derived_order_status := public.derive_procurement_order_status(v_po.order_id);
    IF v_derived_order_status IS NOT NULL THEN
      UPDATE public.procurement_orders
      SET status = v_derived_order_status, updated_at = now()
      WHERE id = v_po.order_id
        AND status IS DISTINCT FROM v_derived_order_status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_purchase_order_item_lifecycle() FROM PUBLIC, anon, authenticated;

-- Secure Digital Key Deliveries (OTP-gated download)
CREATE TABLE IF NOT EXISTS public.digital_key_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  order_id uuid NULL REFERENCES public.procurement_orders(id) ON DELETE CASCADE,
  order_number text NOT NULL,
  sub_order_id text NOT NULL,
  po_number text NULL,
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  client_admin_email text NOT NULL,
  item_name text NOT NULL,
  notes text NULL,
  file_name text NOT NULL,
  file_mime_type text NULL,
  file_data_url text NOT NULL,
  otp_hash text NULL,
  otp_expires_at timestamptz NULL,
  otp_attempts integer NOT NULL DEFAULT 0,
  download_count integer NOT NULL DEFAULT 0,
  last_downloaded_at timestamptz NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_digital_key_deliveries_token ON public.digital_key_deliveries (token);
CREATE INDEX IF NOT EXISTS idx_digital_key_deliveries_sub_order ON public.digital_key_deliveries (sub_order_id);

ALTER TABLE public.digital_key_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_key_deliveries FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_digital_key_delivery(
  p_order_number text,
  p_sub_order_id text,
  p_po_number text DEFAULT NULL,
  p_item_name text DEFAULT 'Digital License',
  p_notes text DEFAULT NULL,
  p_file_name text DEFAULT 'license-key',
  p_file_mime_type text DEFAULT 'application/octet-stream',
  p_file_data_url text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_order public.procurement_orders%ROWTYPE;
  v_admin_email text;
  v_token text;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(p_file_data_url), '') IS NULL THEN
    RAISE EXCEPTION 'Key file is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE order_number = p_order_number
  LIMIT 1;

  IF v_order.client_id IS NOT NULL THEN
    SELECT pu.email INTO v_admin_email
    FROM public.portal_users pu
    WHERE pu.client_id = v_order.client_id
      AND lower(COALESCE(pu.status, 'active')) = 'active'
      AND NULLIF(btrim(pu.email), '') IS NOT NULL
    ORDER BY
      CASE WHEN lower(COALESCE(pu.role, '')) LIKE '%admin%' THEN 0 ELSE 1 END,
      pu.created_at ASC
    LIMIT 1;

    IF v_admin_email IS NULL THEN
      SELECT co.email INTO v_admin_email
      FROM public.client_organizations co
      WHERE co.id = v_order.client_id;
    END IF;
  END IF;

  v_admin_email := COALESCE(NULLIF(btrim(v_admin_email), ''), NULLIF(btrim(v_order.requester_email), ''), '');
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

  INSERT INTO public.digital_key_deliveries (
    token, order_id, order_number, sub_order_id, po_number,
    client_id, client_admin_email, item_name, notes,
    file_name, file_mime_type, file_data_url, created_by
  ) VALUES (
    v_token, v_order.id, COALESCE(p_order_number, ''), COALESCE(p_sub_order_id, ''), p_po_number,
    v_order.client_id, v_admin_email, COALESCE(NULLIF(btrim(p_item_name), ''), 'Digital License'), p_notes,
    COALESCE(NULLIF(btrim(p_file_name), ''), 'license-key'), p_file_mime_type, p_file_data_url, v_uid
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'id', v_id,
    'token', v_token,
    'clientAdminEmail', v_admin_email
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_digital_key_delivery(text, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_digital_key_delivery(text, text, text, text, text, text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_digital_key_delivery_info(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.digital_key_deliveries%ROWTYPE;
  v_masked_email text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.digital_key_deliveries
  WHERE token = p_token
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secure delivery link not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app.is_nido_internal() AND v_row.client_id IS NOT NULL AND v_row.client_id <> app.current_client_id() THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to this delivery link' USING ERRCODE = '42501';
  END IF;

  v_masked_email := CASE
    WHEN v_row.client_admin_email LIKE '%@%' THEN
      left(split_part(v_row.client_admin_email, '@', 1), 2) || '***@' || split_part(v_row.client_admin_email, '@', 2)
    ELSE v_row.client_admin_email
  END;

  RETURN jsonb_build_object(
    'orderNumber', v_row.order_number,
    'subOrderId', v_row.sub_order_id,
    'itemName', v_row.item_name,
    'fileName', v_row.file_name,
    'notes', v_row.notes,
    'maskedAdminEmail', v_masked_email,
    'clientAdminEmail', v_row.client_admin_email,
    'downloadCount', v_row.download_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_digital_key_delivery_info(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_digital_key_delivery_info(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.request_digital_key_otp(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_row public.digital_key_deliveries%ROWTYPE;
  v_otp text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.digital_key_deliveries
  WHERE token = p_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secure delivery link not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app.is_nido_internal() AND v_row.client_id IS NOT NULL AND v_row.client_id <> app.current_client_id() THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to this delivery link' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(v_row.client_admin_email), '') IS NULL THEN
    RAISE EXCEPTION 'No Client Admin email configured for this organization' USING ERRCODE = 'P0001';
  END IF;

  v_otp := lpad((floor(random() * 900000) + 100000)::int::text, 6, '0');

  UPDATE public.digital_key_deliveries
  SET otp_hash = encode(digest(v_otp, 'sha256'), 'hex'),
      otp_expires_at = now() + interval '10 minutes',
      otp_attempts = 0
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'otp', v_otp,
    'clientAdminEmail', v_row.client_admin_email,
    'orderNumber', v_row.order_number,
    'itemName', v_row.item_name,
    'fileName', v_row.file_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.request_digital_key_otp(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_digital_key_otp(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.verify_digital_key_otp(p_token text, p_otp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_row public.digital_key_deliveries%ROWTYPE;
  v_input_hash text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.digital_key_deliveries
  WHERE token = p_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secure delivery link not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app.is_nido_internal() AND v_row.client_id IS NOT NULL AND v_row.client_id <> app.current_client_id() THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to this delivery link' USING ERRCODE = '42501';
  END IF;

  IF v_row.otp_hash IS NULL OR v_row.otp_expires_at IS NULL THEN
    RAISE EXCEPTION 'Please request a 6-digit OTP first.' USING ERRCODE = 'P0001';
  END IF;

  IF now() > v_row.otp_expires_at THEN
    RAISE EXCEPTION 'This OTP has expired. Please request a new OTP.' USING ERRCODE = 'P0001';
  END IF;

  IF v_row.otp_attempts >= 5 THEN
    RAISE EXCEPTION 'Maximum OTP attempts exceeded. Please request a new OTP.' USING ERRCODE = 'P0001';
  END IF;

  v_input_hash := encode(digest(btrim(COALESCE(p_otp, '')), 'sha256'), 'hex');
  IF v_input_hash <> v_row.otp_hash THEN
    UPDATE public.digital_key_deliveries
    SET otp_attempts = otp_attempts + 1
    WHERE id = v_row.id;
    RAISE EXCEPTION 'Invalid 6-digit OTP. Please try again.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.digital_key_deliveries
  SET download_count = download_count + 1,
      last_downloaded_at = now(),
      otp_hash = NULL,
      otp_expires_at = NULL
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'fileName', v_row.file_name,
    'fileMimeType', COALESCE(v_row.file_mime_type, 'application/octet-stream'),
    'fileDataUrl', v_row.file_data_url
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_digital_key_otp(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_digital_key_otp(text, text) TO authenticated, service_role;
