-- Migration 20261208000061: Atomic Confirmed PO item stock restoration,
-- shipment/delivery guard on cancellation, and procurement_order_items sync.

ALTER TABLE public.purchase_order_items
  ADD COLUMN IF NOT EXISTS stock_restored boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS stock_restored_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS dispatched_qty integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivered_qty integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipped_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS serial_numbers text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'inventory_transactions_transaction_type_check'
  ) THEN
    ALTER TABLE public.inventory_transactions
      DROP CONSTRAINT inventory_transactions_transaction_type_check;
  END IF;

  ALTER TABLE public.inventory_transactions
    ADD CONSTRAINT inventory_transactions_transaction_type_check
    CHECK (
      transaction_type IN (
        'Order Reserved', 'Reservation Released', 'PO Raised', 'PO Cancelled',
        'GRN Accepted', 'Stock In', 'Stock Out', 'Stock Correction',
        'Vendor Stock Updated', 'Return Restocked'
      )
    );
END
$$;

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
BEGIN
  -- Only act on status changes
  IF NEW.item_status IS NOT DISTINCT FROM OLD.item_status THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = NEW.purchase_order_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'System')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'System');

  -- Transitioning into Cancelled
  IF lower(COALESCE(NEW.item_status, '')) = 'cancelled'
     AND lower(COALESCE(OLD.item_status, '')) <> 'cancelled' THEN

    -- Guard: cannot cancel an item already shipped or delivered
    IF lower(COALESCE(OLD.item_status, '')) IN ('shipped', 'partially delivered', 'delivered') THEN
      RAISE EXCEPTION 'Cannot cancel PO item % because it is already %', NEW.sub_order_id, OLD.item_status
        USING ERRCODE = 'P0001';
    END IF;

    NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());

    -- Check if digital product
    IF NEW.master_catalogue_item_id IS NOT NULL THEN
      SELECT (lower(COALESCE(product_type, 'physical')) = 'digital')
      INTO v_is_digital
      FROM public.master_catalogue_items
      WHERE id = NEW.master_catalogue_item_id;
    END IF;

    -- Scenario B: Confirmed PO (stock_consumed = true) -> atomically restore physical_stock once
    IF COALESCE(v_po.stock_consumed, false) = true
       AND NOT COALESCE(OLD.stock_restored, false)
       AND NOT COALESCE(v_is_digital, false)
       AND COALESCE(NEW.quantity, 0) > 0 THEN

      SELECT * INTO v_vp
      FROM public.vendor_products
      WHERE vendor_id = v_po.vendor_id
        AND master_catalogue_item_id = NEW.master_catalogue_item_id
      FOR UPDATE;

      IF FOUND THEN
        v_prev_qty := COALESCE(v_vp.physical_stock, 0);
        v_new_qty := v_prev_qty + NEW.quantity;

        UPDATE public.vendor_products
        SET physical_stock = v_new_qty,
            updated_at = now()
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
          COALESCE(NEW.product_name, 'Product'),
          v_po.vendor_id,
          v_po.client_id,
          v_po.id,
          NEW.id,
          'physicalStock',
          NEW.quantity,
          v_prev_qty,
          v_new_qty,
          v_actor_name,
          COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), 'Confirmed PO item cancelled')
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        NEW.stock_restored := true;
        NEW.stock_restored_at := now();
      END IF;
    END IF;

    -- Sync linked procurement_order_items row if present and not already cancelled
    IF NEW.order_item_id IS NOT NULL THEN
      UPDATE public.procurement_order_items
      SET item_status = 'Cancelled',
          cancelled_at = COALESCE(cancelled_at, now()),
          cancel_reason = COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), cancel_reason)
      WHERE id = NEW.order_item_id
        AND lower(COALESCE(item_status, '')) <> 'cancelled';
    END IF;
  END IF;

  -- Record item_status_history for every PO item status transition
  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
    sub_order_id, entity_type, previous_status, new_status, qty, reason,
    note, actor_id, actor_name, actor_role
  ) VALUES (
    v_po.order_id, NEW.order_item_id, v_po.id, NEW.id,
    NEW.sub_order_id, 'purchase_order_item', OLD.item_status, NEW.item_status, NEW.quantity,
    NEW.cancel_reason,
    format('PO %s item %s status changed from %s to %s', v_po.po_number, COALESCE(NEW.sub_order_id, NEW.id::text), COALESCE(OLD.item_status, 'Pending'), NEW.item_status),
    v_uid, v_actor_name, 'nido_internal'
  );

  -- Re-derive parent procurement order status if linked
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

DROP TRIGGER IF EXISTS trg_purchase_order_item_lifecycle ON public.purchase_order_items;
CREATE TRIGGER trg_purchase_order_item_lifecycle
  BEFORE UPDATE OF item_status ON public.purchase_order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_purchase_order_item_lifecycle();
