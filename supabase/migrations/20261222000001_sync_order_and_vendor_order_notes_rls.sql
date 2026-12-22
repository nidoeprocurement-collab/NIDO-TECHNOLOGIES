-- Allow internal users with vendor_orders permissions (e.g. Vendor Management Head)
-- to read procurement_orders (for order UUID/number lookup) and read/insert
-- order_status_history notes so Order Details and Vendor Order Detail notes
-- sync bidirectionally across all authorized internal roles.

DROP POLICY IF EXISTS procurement_orders_select ON public.procurement_orders;
CREATE POLICY procurement_orders_select ON public.procurement_orders
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('orders', 'view')
        OR app.has_nido_permission('vendor_orders', 'view')
      )
    )
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS order_status_history_select ON public.order_status_history;
CREATE POLICY order_status_history_select ON public.order_status_history
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('orders', 'view')
        OR app.has_nido_permission('vendor_orders', 'view')
      )
    )
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS order_status_history_insert ON public.order_status_history;
CREATE POLICY order_status_history_insert ON public.order_status_history
  FOR INSERT TO authenticated
  WITH CHECK (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('orders', 'edit')
        OR app.has_nido_permission('vendor_orders', 'edit')
      )
    )
    OR client_id = app.current_client_id()
  );
