-- Migration 20261209000075:
-- 1. Ensure newly inserted procurement_order_items for Pending (non-deferred) orders start as 'Pending' BEFORE INSERT
-- 2. Backfill existing unconfirmed Pending orders (e.g., ORD-000020) whose items were inserted as 'Processing' before migration 74

CREATE OR REPLACE FUNCTION public.handle_procurement_item_initial_pending()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.procurement_orders%ROWTYPE;
BEGIN
  SELECT * INTO v_order FROM public.procurement_orders WHERE id = NEW.order_id;
  IF FOUND
     AND NOT COALESCE(v_order.defer_purchase_orders, false)
     AND v_order.status = 'Pending'
     AND lower(COALESCE(NEW.item_status, '')) IN ('processing', '') THEN
    NEW.item_status := 'Pending';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_procurement_item_initial_pending() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_procurement_item_initial_pending ON public.procurement_order_items;
CREATE TRIGGER trg_procurement_item_initial_pending
  BEFORE INSERT ON public.procurement_order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_procurement_item_initial_pending();

-- Backfill existing unconfirmed orders whose items still say 'Processing' despite no confirmed PO
UPDATE public.procurement_order_items poi
SET item_status = 'Pending'
FROM public.procurement_orders o
WHERE poi.order_id = o.id
  AND o.status = 'Pending'
  AND NOT COALESCE(o.defer_purchase_orders, false)
  AND lower(COALESCE(poi.item_status, '')) = 'processing'
  AND NOT EXISTS (
    SELECT 1
    FROM public.purchase_order_items poitem
    JOIN public.purchase_orders po ON po.id = poitem.purchase_order_id
    WHERE (poitem.order_item_id = poi.id OR poitem.sub_order_id = poi.sub_order_id)
      AND po.status NOT IN ('Draft', 'Cancelled')
      AND lower(COALESCE(poitem.item_status, '')) <> 'cancelled'
  );
