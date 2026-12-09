-- Migration 20261209000074:
-- Ensure newly placed order items start in 'Pending' status in both Client Portal
-- and NIDO Order Details until their corresponding PO is confirmed via
-- raise_purchase_order_and_consume_stock (which transitions them to 'Processing').

CREATE OR REPLACE FUNCTION public.handle_procurement_item_auto_draft_po()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.procurement_orders%ROWTYPE;
BEGIN
  SELECT * INTO v_order FROM public.procurement_orders WHERE id = NEW.order_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Newly created non-deferred orders start Pending; keep item_status Pending until PO confirmation
  IF NOT COALESCE(v_order.defer_purchase_orders, false)
     AND v_order.status = 'Pending'
     AND lower(COALESCE(NEW.item_status, '')) IN ('processing', '') THEN
    UPDATE public.procurement_order_items
    SET item_status = 'Pending'
    WHERE id = NEW.id
      AND lower(COALESCE(item_status, '')) IN ('processing', '');
  END IF;

  IF NEW.vendor_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF COALESCE(v_order.defer_purchase_orders, false) OR v_order.status IN ('Cancelled', 'Draft') THEN
    RETURN NEW;
  END IF;

  PERFORM public._internal_create_draft_pos_for_order(v_order.id, COALESCE(v_order.payment_terms, 'Net 30'), v_order.created_by);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_procurement_item_auto_draft_po() FROM PUBLIC, anon, authenticated;
