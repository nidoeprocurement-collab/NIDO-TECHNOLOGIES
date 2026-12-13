-- Migration 20261213000089:
-- 1. Allow 'Provisioning' and 'Activated' on purchase_orders.status CHECK constraint
--    so digital PO status updates (e.g. Processing -> Provisioning -> Provisioned -> Validated)
--    persist without failing purchase_orders_status_check.
-- 2. In handle_purchase_order_item_lifecycle, sync digital PO item status changes
--    (Processing, Provisioning, Partially Provisioned, Provisioned, Validated) to
--    the linked procurement_order_items row without altering physical order handling.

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
      'Vendor Notified',
      'Accepted',
      'Dispatched',
      'Completed',
      'Cancelled'
    )
    OR status LIKE 'Partially Provisioned%'
  );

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

    -- Enforce post-shipment block at DB/trigger level
    IF lower(COALESCE(OLD.item_status, '')) IN ('shipped', 'partially delivered', 'delivered') THEN
      RAISE EXCEPTION 'Cannot cancel PO item % because it is already %', NEW.sub_order_id, OLD.item_status
        USING ERRCODE = 'P0001';
    END IF;

    NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());

    IF COALESCE(v_po.stock_consumed, false) = true THEN
      -- Post-confirmation cancellation: restore vendor physical stock once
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
  ELSIF COALESCE(v_is_digital, false)
    AND NEW.order_item_id IS NOT NULL
    AND (
      v_new_lower IN ('processing', 'provisioning', 'provisioned', 'validated')
      OR v_new_lower LIKE 'partially provisioned%'
    ) THEN
    -- Sync digital PO item fulfillment progress to the linked client order item.
    UPDATE public.procurement_order_items
    SET item_status = NEW.item_status,
        updated_at = now()
    WHERE id = NEW.order_item_id
      AND lower(COALESCE(item_status, '')) <> 'cancelled';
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
